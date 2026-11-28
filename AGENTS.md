# Mission board

## Purpose

A private board where I manage my missions as a team lead: see all of them at once, pick the next one, open any mission for its full context (notes, mails, deadlines, partners), and reorder or update by dragging. An AI agent on the same machine must be able to make the changes I dictate just as easily.

What I look at when choosing a mission: length, status (can start, being worked on, partly done, blocked on someone), and importance (one order across all missions).

## How it is built

- Plain files are the truth: one folder per mission, one file for the importance order, one change log. See [docs/DESIGN.md](docs/DESIGN.md); it is the contract, change it before changing behaviour.
- A small local web server shows the board in the browser and writes my drags and edits to those files.
- A command line does the same changes for an AI agent.
- Node.js 18 or newer, no npm packages. Tests run with `node --test`.

## Non-negotiables

- Real mission data never enters this repository. Only invented sample missions live here (`sample-data/`).
- It runs on an offline Windows machine: no network calls, no CDN links, no packages to download.
- Never lose data: writes are atomic, every change is logged and can be undone.
- An agent changes missions through small named changes, never by rewriting whole files.
- The server listens on 127.0.0.1 only.

## Layout

- `app/` — server, command line, library, board page, tests.
- `sample-data/` — invented missions used by tests and demos.
- `prototype/` — the throwaway board the design grew from; reference only.
- `scripts/bundle.sh` — builds the zip that carries the repository to the work machine.
- `docs/` — [DESIGN.md](docs/DESIGN.md), backlog in [TODO.md](docs/TODO.md), finished work in [TODO-ARCHIVE.md](docs/TODO-ARCHIVE.md).

## Working here

- On the work machine, read [docs/HANDOFF.md](docs/HANDOFF.md) first.
- Run all tests: `node --test app/test/`
- Run the board on the sample: `node app/server.mjs --data sample-data` (copy the sample first if you will change it).
- Bundle for the work machine: `scripts/bundle.sh` (Linux, needs `zip`) zips committed `main` into `dist/`. It bundles whatever git tracks, so new tracked files need nothing. Update the script, its checks and its line under "Running on the work machine" in [DESIGN.md](docs/DESIGN.md) in the same change when you add something the work machine needs outside git, something that must stay out, a new required file, or a line-ending rule; then run it once to see it pass.
