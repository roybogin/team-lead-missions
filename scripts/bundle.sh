#!/usr/bin/env bash
# Build the zip that carries this repository to the offline work machine.
#
# What goes in: a fresh clone of one committed branch (default: main), with its git history,
# checked out on `main`, and no remote (origin is unreachable there; see docs/HANDOFF.md).
# Only committed files go in, so uncommitted edits, .claude/, data/ and backups/ never do.
#
# Usage: scripts/bundle.sh [--ref <branch-or-commit>] [--out <dir>]
#   --ref  what to bundle (default: main)
#   --out  where to write team-lead-missions-<date>-<sha>.zip (default: dist/, git-ignored)
#
# Keep this script in step with the work machine's needs: if a change adds something the
# bundle must contain or must leave out, or changes a rule checked below, update it here.
set -euo pipefail

repo=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
ref=main
out="$repo/dist"
while [ $# -gt 0 ]; do
  case "$1" in
    --ref) ref=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

command -v zip >/dev/null || { echo "zip is not installed." >&2; exit 1; }
sha=$(git -C "$repo" rev-parse --verify --short "$ref^{commit}")
name="team-lead-missions"
zipfile="$out/$name-$(date +%F)-$sha.zip"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dest="$work/$name"

# Clone, put main at the chosen commit, then drop every other ref so gc keeps only what main reaches.
git clone --quiet --no-local --no-tags --no-checkout "$repo" "$dest"
git -C "$dest" checkout --quiet -B main "$sha"
for b in $(git -C "$dest" for-each-ref --format='%(refname:short)' refs/heads); do
  [ "$b" = main ] || git -C "$dest" branch --quiet -D "$b"
done
git -C "$dest" remote remove origin
git -C "$dest" reflog expire --expire=now --all
git -C "$dest" gc --quiet --prune=now

# Checks: what docs/HANDOFF.md promises the agent on the work machine.
fail() { echo "Bundle check failed: $1" >&2; exit 1; }
[ "$(git -C "$dest" branch --format='%(refname:short)')" = main ] || fail "branches other than main"
[ -z "$(git -C "$dest" remote)" ] || fail "a remote is still set"
[ -z "$(git -C "$dest" status --porcelain)" ] || fail "the checkout is not clean"
for f in AGENTS.md AGENT-GUIDE.md README.md start.cmd docs/HANDOFF.md docs/DESIGN.md app/server.mjs app/missions.mjs sample-data; do
  [ -e "$dest/$f" ] || fail "$f is missing"
done
for f in "$dest"/*.cmd "$dest"/*.bat; do
  [ -e "$f" ] || continue
  if grep -q $'[^\r]$' "$f"; then fail "$(basename "$f") is not CRLF"; fi
done
for f in data backups .claude CLAUDE.local.md; do
  [ ! -e "$dest/$f" ] || fail "$f must not be in the bundle"
done

mkdir -p "$out"
rm -f "$zipfile"
(cd "$work" && zip -qr -X "$zipfile" "$name")
echo "Bundled $ref ($sha) into $zipfile ($(du -h "$zipfile" | cut -f1))"
