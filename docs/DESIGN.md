---
doc: design
status: current
date: 2026-11-25
purpose: the contract for the mission board — data format, changes, server, command line, board
---

# Mission board — design

## What it is

A private mission board for one team lead. Missions live as plain files in a data folder. A local web server shows them as a board and writes drags and edits back to the files. A command line makes the same changes for an AI agent working on the machine.

The look and behaviour of the board are defined by [prototype/board.html](../prototype/board.html). The real board keeps them and replaces the browser storage with the server.

## Constraints

- Node.js 18+, ES modules, no npm packages, no network access at run time.
- Runs on Windows (the target) and Linux (development). Use `node:path` for every path; never build paths with string joins.
- Real data never enters the repository. `sample-data/` holds invented missions.
- A few dozen open missions, a few hundred over time. Simplicity beats speed.

## Data folder

Chosen with `--data <dir>` or the `MISSIONS_DATA` environment variable; default `./data`.

```
order.txt                    importance order: one mission id per line, most important first
changes.jsonl                change log, one JSON object per line, append-only
missions/
  M-003/
    mission.md               fields and notes
    mails/
      2026-11-09-questionnaire.md     one mail: header + text
      2026-11-09-questionnaire.msg    the original file, when there is one
```

### Mission ids

`M-` followed by at least three digits (`M-003`). The folder name is the id. A new mission gets the highest existing number plus one; numbers are never reused. Anywhere an id is read from a person or an agent, `M-3`, `m3`, `M 3` and `M-003` all mean `M-003`.

### mission.md

```
---
title: Answer the audit questionnaire
status: blocked
length: medium
people: me, Dana
waiting: Dana in Legal
due: 2026-12-15
partners: Legal, Finance
periods: 2026-11-10..2026-11-18, 2026-11-25..
created: 2026-11-09
link: Last year's submission | https://intranet.example/audit/2025
link: Mission folder | \\share\missions\M-003
---
# Background
Free notes in Markdown, as long as needed.
```

- The header is `key: value` lines between two `---` lines. Values are single-line. This is deliberately simpler than YAML; do not use a YAML parser.
- `status`: `start` (can start), `working` (being worked on), `partial` (partly done), `blocked` (blocked on someone), `done`.
- `length`: `short` (up to 2 weeks), `medium` (up to a month), `long` (over a month).
- `people`: comma-separated names; empty when nobody is assigned.
- `periods`: comma-separated `from..to` date ranges when the mission was worked on; an open range `from..` means work is going on now.
- `link` may repeat: `name | target`. The target is a URL or a file path.
- Dates are `YYYY-MM-DD`.
- Keys the program does not know are kept, in place, when the file is rewritten. Line endings (LF or CRLF) are kept as found.
- Everything after the second `---` is the notes, kept byte for byte unless a change edits the notes.
- A missing key reads as empty. A missing `status` reads as `start`, a missing `length` as `short`.

### Mail files

`mails/<date>-<slug>.md`, same header style: `subject`, `from`, `date`, `file` (name of the original beside it, optional), then the mail text.

### order.txt

Open missions only, most important first. Reading is forgiving: an open mission missing from the file counts as last; an id with no folder or a done mission is skipped. Writing always produces a clean file. Marking a mission done removes it from the order; reopening one puts it last.

### changes.jsonl

One entry per applied change group:

```json
{"time":"2026-11-25T14:02:11.120Z","by":"board","lines":["M-013 status: Can start → Blocked on someone","M-013 move above M-008"],"files":{"order.txt":{"before":"…","after":"…"},"missions/M-013/mission.md":{"before":"…","after":"…"}}}
```

`files` holds the full text of each touched file before and after (`null` when the file did not exist or was removed). It is what makes undo possible. `by` is `board`, `cli`, or the name an agent passes. An undo appends its own entry (`"undo": <time of the undone entry>`) and never deletes lines.

## Changes

Every modification goes through one function that takes a list of changes, checks all of them, applies them to memory, writes the touched files atomically (temp file in the same folder, then rename), and appends one log entry. If any change in the list is invalid, nothing is written.

### Change objects

| Change | Fields | Effect |
|---|---|---|
| `set` | `id`, `field`, `value`, optional `expect` | Set `title`, `status`, `length`, `waiting`, `due` or `partners`. With `expect`, refuse unless the current value equals it. |
| `move` | `id`, `where` (`above`, `below`), `other` | Place the mission directly above or below another in the importance order. |
| `rank` | `id`, `to` (`top`, `bottom`, or a 1-based position), or `up` or `down` (a number of places) | Place the mission at that position among open missions, or move it that many places; a move past the top or the bottom stops there. |
| `person` | `id`, `add` or `remove` (a name) | Add or remove one person. |
| `note` | `id`, `text` | Append text to the notes on a new line. |
| `notes` | `id`, `text`, optional `expect`; or `id`, `find`, `replace` | Replace the whole notes, or replace the one place where `find` appears (refused when it appears nowhere or more than once; an empty `replace` deletes it). With `expect` (the text the editor started from), refuse if the notes changed meanwhile; the refusal carries `code: "notes-changed"` and the current `notes`, which the server passes through in its 400 answer. Line endings and trailing whitespace are ignored in the comparison. |
| `period` | `id`, `add` `{from,to}` or `set` `{index,from,to}` or `remove` `index` | Edit the work periods. An open period (no end) is refused on a mission that is not `working`, and a second open period is refused: `check` reports both, so they are never written. |
| `link` | `id`, `add` `{name,target}` or `remove` (index, or a name or target) | Edit links. A name matches regardless of case; it is refused when it matches no link or several. |
| `mail` | `id`, `add` `{subject,from,date,body,file?}` or `remove` (file name of the `.md` or of the original) | Add or remove a mail file. |
| `attach` | `id`, `name`, `bytes` | Attach a mail file (`.msg` or `.eml`): its original is saved beside a mail file read from it, as for a dropped mail. Only for callers inside the program (the command line, the drop routes); `bytes` must be a byte array, so the JSON of `/api/apply` cannot carry one. |
| `new` | `title`, optional other fields | Create a mission, last in importance, status `start` unless given. |

Rules that follow a status change:

- Entering `working` opens a period starting today, unless one is open.
- Leaving `working` closes the open period today.
- The board's "Add a period" sends an open period from today only for a `working` mission with none open; otherwise it sends a one-day period (today..today) to edit.
- Entering `done` removes the mission from the order; leaving `done` appends it.

Validation: the id exists, the field and value are allowed, dates are real dates, `move` targets an open mission other than itself. Errors are sentences a person can act on ("There is no mission M-099.").

### Change lines (text)

The text form a person types in the board and an agent passes to the command line. One change per line; the first mission id in the line is the subject.

```
M-013 above M-009            M-013 below M-009          M-013 move above M-009
M-010 to top                 M-010 to bottom            M-010 rank 3
M-010 priority 3             M-010 is third priority    M-010 #3     M-010 top priority    M-010 last
M-010 up 2                   M-010 higher               M-010 down 1     M-010 lower
M-013 more important than M-009                         M-013 less important than M-009
M-008 can start              M-008 status: blocked      M-008 done
M-008 status: blocked -> can start        (refused unless it is blocked now)
M-006 length: long           M-006 medium
M-006 due 2026-12-20         M-006 due: none
M-006 waiting on: Dana in Legal
M-006 title: Plan capacity for Q1
M-006 partners: Product, Finance
M-006 note: talk to Dana first
M-011 add Noa                M-011 add Noa and Amir     M-011 remove Noa
M-006 link: Budget sheet | \\share\budget.xlsx
M-006 link remove: Budget sheet           M-006 link remove: 0
M-006 period add: 2026-11-10..2026-11-18  M-006 period add: 2026-11-25..
M-006 period 0: 2026-11-10..2026-11-20    M-006 period remove: 0
M-006 mail: Budget approved | Yael | 2026-11-20 | Finance approved the full amount.
M-006 mail remove: 2026-11-20-budget-approved.md
M-006 attach: C:\Users\me\Downloads\Budget approved.msg
M-006 notes replace: Only this text stays in the notes.
M-006 note edit: Dana is out => Dana is back
new: Clean the wiki          new long: Rewrite the importer
```

Position phrases mean the same as `rank`: "priority 3", "importance 3", "number 3", "#3", "third", "3rd", "third priority", "second most important", "third in importance" (ordinal words first to twentieth, or numbers with st, nd, rd, th), optionally after "is", "to", "move to", "make it" or "should be"; "top priority", "highest priority" and "the most important" mean the top, "lowest priority", "least important" and "last" the bottom. A bare number alone is not understood. `higher`, `more important` and `up` without a number mean one place; `lower`, `less important` and `down` the same downwards. Indexes of periods and links count from 0, as `show` prints them. In `mail:`, the fields are subject, sender, date and text, separated by `|`; only the subject is needed, a missing date is today, and the text after the third `|` is kept exactly. `note edit:` splits at the first ` => `; nothing after it deletes the found text. `attach:` takes a full path; the command line reads the file, the board's text box refuses it.

Parsing is forgiving about case, id spelling, and a trailing comma or full stop on commands; the text of a note, a title or a new mission is kept exactly as typed. Status words accepted: can start / ready / not started / unblocked; working / being worked on / in progress / started; partly done / partial / parked / paused; blocked / waiting; done / finished / closed. A line that cannot be understood returns a short error with three examples and changes nothing.

Each applied change is described by one line in the log's `lines`, in the canonical form shown in the JSON example above (`M-013 status: Can start → Blocked on someone`, `M-013 move above M-008`, `M-011 who+: Noa`, `M-006 note+: …`, `M-005 work started 2026-11-25`).

## Library (`app/lib/`)

- `store.mjs` — `readState(dataDir)`, `applyChanges(dataDir, changes, {by})`, `undoLast(dataDir, {by})`, `readLog(dataDir, limit)`, `checkData(dataDir)`. Reads the folder fresh on every call; holds nothing in memory between calls.
- `changes.mjs` — `parseChangeLine(text, state)` returning change objects or an error; pure functions that apply changes to a state and describe them. No file access.
- `format.mjs` — parse and serialise `mission.md`, mail files and `order.txt`.

`readState` returns `{ missions: [{id, title, status, length, people[], waiting, due, partners, periods[{from,to}], links[{name,target}], created, notes, mails[{name, subject, from, date, file, body}]}], order: [ids of open missions, cleaned] }`.

Settled while building it:

- A change object names its kind in `type` (`{type:'set', id, field, value}`).
- `parseChangeLine(text, state)` returns `{ok:true, changes}` or `{ok:false, error}`; `parseChangeText` does the same for several lines.
- `applyChanges` and `undoLast` return `{ok:true, lines, state, created, time}` or `{ok:false, error}`. A group that changes nothing returns `ok` with empty `lines` and writes nothing.
- `readLog` returns the newest entries first. `checkData` returns `{ok, problems:[sentences]}`.
- Period and link indexes count from 0.
- "Today" comes from the `today` option, then the `MISSIONS_TODAY` environment variable, then the clock.
- `resolveDataDir(flag)` in `store.mjs` applies the `--data` / `MISSIONS_DATA` / `./data` rule.
- A lock file in the system temp folder lets the server and the command line write at the same time safely.
- Removing a mail deletes only its `.md`; the original file stays, because undo cannot restore binaries.
- A mission file with an unclosed header, or one that is not UTF-8, is refused instead of rewritten.
- New ids also skip numbers found in `changes.jsonl`, so an undone mission's number is never reused.
- `app/test/index.js` loads the test files, because newer Node versions do not search a folder argument.

`undoLast` restores the `before` text of the newest entry that is not an undo and has not been undone, and refuses if any of those files no longer matches its `after` text ("M-013 was changed since; undo it by hand").

## Command line (`app/missions.mjs`)

```
node app/missions.mjs [--data <dir>] list [--status <s>] [--length <l>]
node app/missions.mjs [--data <dir>] show <id> [--json]
node app/missions.mjs [--data <dir>] find <words> …
node app/missions.mjs [--data <dir>] apply "<change line>" ["<change line>" …] [--by <name>]
node app/missions.mjs [--data <dir>] undo
node app/missions.mjs [--data <dir>] log [-n <count>]
node app/missions.mjs [--data <dir>] check
```

`find` is how an agent turns "the mission about X" into an id. It looks for each word (ignoring case and filler words such as "the" or "mission") in the title, people, waiting on, partners, links, notes and mails of every mission, done ones included. It prints at most eight matches, most words matched first, then title matches before other places, then importance; each line is position, id, status, title and where the words were found. No match prints `No mission matches "…".`; both exit 0. `show --json` prints the mission as `readState` returns it, plus `position` (1-based, `null` when done), as one JSON object. `list --all` adds done missions after the open ones. Change lines of one `apply` call are parsed without checking ids first, so a later line can name a mission an earlier line creates; the store checks ids as it applies the group.

`list` prints one line per open mission in importance order: position, id, status, length, people, due, title. `apply` prints the log lines it produced and, after a move, the three missions on each side of the moved one. All lines of one `apply` call are one change group. Exit code 0 on success, 1 on a refused change with the reason on stderr.

## Server (`app/server.mjs`)

`node app/server.mjs [--data <dir>] [--port 4173]`. Listens on 127.0.0.1 only. Rejects requests whose `Host` is not `localhost` or `127.0.0.1` (with the port), and rejects POSTs whose `Origin` header is present and not the server's own.

| Route | Does |
|---|---|
| `GET /` and static files | Serves `app/public/`. |
| `GET /api/state` | `{ missions, order, log }`, where `log` is the newest 50 entries without their `files`. |
| `POST /api/apply` | Body `{changes:[…]}` or `{text:"…"}`; `by` is `board`. Returns `{ok:true, lines, state}` or `{ok:false, error}` with status 400. |
| `POST /api/undo` | Undoes the last change. Same response shape. |
| `GET /api/events` | Server-sent events; sends `changed` when anything under the data folder changes on disk, so edits made by an agent show up without a reload. |
| `GET /files/<id>/mails/<name>` | Serves an original mail file. |
| `POST /api/missions/<id>/mails?name=<file>` | Attaches a dropped `.msg` or `.eml` to a mission. Raw `application/octet-stream` body, 25 MB limit. Returns `{ok, lines, id, mail, file, state}`. |
| `POST /api/open` | Opens a file with the system's default program, as a double-click would. Body is `{id, link:<index>}`, `{id, mail:<file name>}` or `{id, note:<path in the notes>}`; the server looks the target up in the mission and never accepts a bare path. Requires an `Origin` header equal to the server's own. Only absolute paths; program and script extensions are refused; opened with `explorer.exe` (Windows), `xdg-open` or `open`, as one argument, never through a shell. |
| `POST /api/mails/new?name=<file>` | Creates a mission from a dropped mail (status `start`, length `short`, title = subject) with the mail attached. |

A wrong method on a known route is a 405. `POST /api/undo` needs no body.

Ids and file names from requests are validated against the pattern and resolved inside the data folder; anything else is a 400.

## Dropped mails

`app/lib/mailfile.mjs` reads subject, sender, date and plain text out of the bytes of an `.eml` (MIME) or `.msg` (Outlook compound file) without any package: `parseMailFile(name, bytes)` returns `{ok:true, subject, from, date, body}` or `{ok:false, error}`. Anything else, and any damaged file, is refused with a sentence.

`attachMail(dataDir, {id|null, name, bytes}, opts)` in the store saves the original under its cleaned name (a suffix `-2`, `-3` on a clash), writes the `.md` beside it with `file:` naming the original, and logs one change group; `applyChanges` does the same for each `attach` change of a group. The log entry lists `originals: {path: {size, sha256}}`; undo removes them and refuses if one changed. A mail without a date gets today's date. Dates are taken in the machine's local time zone.

On the board, a drag carrying files is a mail drop (told apart from a card drag by `dataTransfer.types`): on a card or a mission page it attaches, anywhere else on the board or on the "Drop a mail here to start a mission" strip it starts a mission.

## Running on the work machine

- `start.cmd` checks for Node.js, picks the data folder (`MISSIONS_DATA`, else `%USERPROFILE%\missions-data`, created empty on first run), makes the daily backup, starts the server on port 4173 and opens the browser.
- `node app/missions.mjs backup [--to <dir>] [--keep <n>]` copies the data folder once per day to a `backups` folder beside it (never inside it), under a dated name, and keeps the newest 14. A copy is made under a temporary name and renamed when complete.
- `README.md` is for the person; `AGENT-GUIDE.md` is the complete instruction for the AI agent on that machine. A test runs every command in the guide against the sample, so the guide cannot drift from the tool.

## Board (`app/public/`)

The prototype, ported:

- State comes from `GET /api/state`; every drag or edit sends changes to `POST /api/apply` and re-renders from the returned state. A refused change shows its error and leaves the board unchanged.
- Three layouts (by status, by length, by importance), the done bar, the mission page with notes, mails and links, people, periods and the importance box, dark mode, "change by text", "what changed" with undo.
- New in the real board: a "New mission" button, and live refresh from `/api/events`.
- The theme choice and the chosen layout stay in the browser's local storage; nothing else does.
- The notes editor sends the text it started from. If the notes changed elsewhere meanwhile, the board shows both texts with "Keep mine", "Keep the other" and "Put the other below mine", and never drops what was typed. Leaving the page saves unsaved notes through the same guard.
- No external resources: no CDN, no web fonts.

## Testing

`node --test app/test/` runs everything. Tests copy `sample-data/` to a temporary folder and never write into the repository. The board is checked by a script that starts the server on a temporary copy, drives the page in headless Chrome with scripted events, and prints PASS or FAIL per check.

## Later

A decision on protecting the data folder, import of the existing OneNote page. See [TODO.md](TODO.md).
