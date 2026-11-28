---
doc: handoff
audience: agent-primary
purpose: read first on the work machine — state, working rules, Windows test notes, machine facts, how the user likes to work
---

# Handoff to the agent on the work machine

Read this, then [AGENTS.md](../AGENTS.md), then [DESIGN.md](DESIGN.md) (the contract). The agent-facing command guide is [AGENT-GUIDE.md](../AGENT-GUIDE.md).

## Where things stand

Built (full entries with Outcome / Checked / Unverified are in [TODO-ARCHIVE.md](TODO-ARCHIVE.md); `grep '^## '` it for the list): mission model, file store and change engine, command line, local server, the board, mail drop (`.msg` / `.eml`), `start.cmd` and daily backups, open file links and mail originals, notes edit guard, plain-speech changes for the agent, people and absences, team and mission timelines, drag-to-edit on timelines, password lock, partners and "waiting on", dated notes, watcher fix for in-place edits, a year of invented sample history.

Open (see [TODO.md](TODO.md); order is priority):
- Add an AI summary to each mission. Blocked on the user: how a program reaches GLM on this machine (address and format, or a command, and where the key is kept). It needs a DESIGN.md exception to the "no network calls" rule first.
- Decide what the timelines still lack (after real use).
- First run on the work machine (blocked on the user, see below).
- Bring the existing OneNote missions in (run here, data cannot leave this machine).
- Decide whether a person can be erased from the log; design the private-network LDAP version (both parked).

Never run on Windows (every archive entry says "Unverified: Windows"). Treat all of this as untested until the user reports it:
- `start.cmd`: password prompt (hidden input, only the piped path is tested), a data folder at a drive root such as `D:\` is known to be mishandled.
- Lock and login in the browser.
- Dragging a mail straight out of Outlook onto the board (whether Outlook hands the browser a file is unknown); dragging a saved `.msg` from Explorer is the fallback.
- "Open" on a file-share link and "Open in mail program" (go through `explorer.exe`).
- Undo of "create a mission": the folder is removed while an open folder watch may still hold it on Windows.
- The folder watches and the one-second poll on Windows.
- Browsers other than Chrome, touch input, phone width, the "disconnected, retrying" path.

The user's own checklist for the first run is the "First run on the work machine" task in TODO.md. Help with it; write results into TODO.md / TODO-ARCHIVE.md.

## How work is done here

- DESIGN.md is the contract: change it before changing behaviour.
- Test first: write the failing test, then the code.
- The bundle starts checked out on `main` (the only branch). Branch each feature from `main` (`git switch -c feat/name`), one branch per feature. Run both suites (see below) before calling it done.
- A separate review pass (a fresh look at the diff, ideally by another agent or session) before merging.
- An agent changes missions only through the CLI's small named changes (see AGENT-GUIDE.md), never by rewriting whole mission files. Real data stays out of the repo.
- Backlog: keep TODO.md current. When a task is done, move it to TODO-ARCHIVE.md with the date in the heading and the lines `Outcome:`, `Checked:` (commands and counts), `Unverified:` (what you could not test, such as Windows items). Copy the style of existing entries.
- Commit and push only when the user asks. Never run destructive git commands (reset --hard, force push, clean, checkout over changes, branch -D).

## Tests on Windows

- Unit and server tests, Node 18+: `node --test app/test/` (expect all to pass; 222 on Linux at the last run). Verified only on Node 22. Node 18/20 scan the whole `test` folder and run every `.mjs` in it, including `ui-check.mjs` (guarded by `NODE_TEST_CONTEXT`, so it does nothing there), `helpers.mjs` and `cfb.mjs` (no side effects beyond a cleanup hook). That is reasoned, not tested on Node 18/20; if the run there shows extra files or failures, say so.
- Browser checks drive a real Chromium over the DevTools protocol: `node app/test/ui-check.mjs`. It needs Node 22 (it uses the built-in `WebSocket`) and a Chromium browser given by `CHROME`. The default is `/usr/bin/google-chrome`, which does not exist on Windows, so always set `CHROME`.

PowerShell, Chrome:

    $env:CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'; node app/test/ui-check.mjs

PowerShell, Edge:

    $env:CHROME = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'; node app/test/ui-check.mjs

cmd, Chrome:

    set "CHROME=C:\Program Files\Google\Chrome\Application\chrome.exe" && node app/test/ui-check.mjs

cmd, Edge:

    set "CHROME=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" && node app/test/ui-check.mjs

Expected end: `N of N checks passed` (48 of 48 on Linux with Chrome).

Nothing in `ui-check.mjs` has run on Windows. From reading it, this is what may need adjusting:
- Default browser path `/usr/bin/google-chrome` (set `CHROME`, above).
- Node 22 needed for the global `WebSocket`; Node 18/20 fail at setup. Node 18 is enough for the unit tests only.
- It starts the browser with `--headless=new --no-sandbox --remote-debugging-port=0` and reads the port from `DevToolsActivePort` in a fresh profile folder under `os.tmpdir()` (on Windows `%TEMP%`). Edge accepts these flags, but this is untested. If the port file never appears, the script says "Chrome did not report a DevTools port".
- Shutdown uses `chrome.kill('SIGKILL')`. On Windows Node ends the browser process unconditionally, but child processes can linger and hold the profile folder, so the final `fs.rm` of the temp folder (errors are swallowed) may leave `mission-ui-*` folders in `%TEMP%`. Harmless; delete by hand.
- File-drop checks pass Windows paths (built with `path.join`) to `Input.dispatchDragEvent`; untested with backslash paths.
- Many waits are timing based and were tuned on a fast Linux machine; on a slow or antivirus-scanned machine some checks may time out. Do not run several at once: parallel runs on a busy machine fail (archived as dropped).
- Strings with `\\share\...` and `C:\...` in the checks are test data, not platform code. Paths for reading the data folder are built with `path.join` and split on `/`, which is fine.
- Screenshots go to a `mission-ui-shots-*` folder in the temp dir; set `SHOTS_DIR` to keep them elsewhere.

If a check fails only on Windows, say so in the Unverified line instead of weakening the check.

## Machine facts

- Offline: no npm install, no CDN, no web access. Node built-ins only. Do not add packages.
- Git remote `origin` is unreachable here (removed in the bundle). Work on local branches; the user carries results out.
- Real mission data never goes into this repository. Use `sample-data/` (copy it before changing). The real data folder lives outside the repo.
- The server binds `127.0.0.1` only. No network calls from the app.
- Line endings: `start.cmd` and other `.cmd` / `.bat` files are CRLF (`.gitattributes`); `sample-data/` bytes are kept exactly as committed.

## How the user likes to work with the agent

- Short, practical replies. Lead with the answer or result, then only the detail needed to act. No recaps or background unless asked.
- State points directly.
- When the user must do a step, give the exact command, where to run it (which folder, which shell) and what they should see.
- Ask before committing or pushing.
- In a brainstorm: challenge the user's idea, ask few questions, explain the reasoning, and show something concrete to try.
