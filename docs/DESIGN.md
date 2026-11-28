---
doc: design
status: current
date: 2026-11-27
purpose: the contract for the mission board — data format, changes, people, server, command line, board
---

# Mission board — design

## What it is

A private mission board for one team lead. Missions and the people of the team live as plain files in a data folder. A local web server shows them as a board and writes drags and edits back to the files. A command line makes the same changes for an AI agent working on the machine.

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
people/
  dana/
    person.md                one person of the team: name, absences, plans, notes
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
periods: 2026-11-10..2026-11-11 (Dana), 2026-11-12..2026-11-18 (Dana, Noa), 2026-11-25..
blocked: 2026-11-19..2026-11-24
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
- `periods`: comma-separated `from..to` date ranges when the mission was worked on; an open range `from..` means work is going on now. Each range may carry the names of the people who worked in it, in parentheses: `2026-11-12..2026-11-18 (Dana, Noa)`. A range without parentheses has **unknown** names (all older data looks like this, and stays valid). `()` says nobody worked; no rule ever writes it. Ranges are split at commas outside parentheses.
- `blocked`: comma-separated date ranges in the same format, without names, when the mission was blocked. An open range means it is blocked now. A gap covered by neither `periods` nor `blocked` is idle.
- `link` may repeat: `name | target`. The target is a URL or a file path.
- Dates are `YYYY-MM-DD`.
- Keys the program does not know are kept, in place, when the file is rewritten. Line endings (LF or CRLF) are kept as found.
- Everything after the second `---` is the notes, kept byte for byte unless a change edits the notes.
- A missing key reads as empty. A missing `status` reads as `start`, a missing `length` as `short`.

### Mail files

`mails/<date>-<slug>.md`, same header style: `subject`, `from`, `date`, `file` (name of the original beside it, optional), then the mail text.

### person.md

`people/<folder>/person.md`, one per person of the team, including the lead (a normal person named `me`).

```
---
name: Dana
away: 2026-11-26..2026-11-29 | vacation
away: 2026-12-20..2027-01-03 | reserve duty
next: M-012 | 2027-01-04
next: M-010
goal: Run a design review on her own | 2027-03-31
event: 2026-12-14..2026-12-16 | Kubernetes course
event: 2027-06-30 | contract ends
left:
created: 2026-11-27
---
Free notes in Markdown.
```

- Same header rules as `mission.md`: unknown keys kept in place, line endings kept, notes kept byte for byte. No role or skills.
- `name` is required and unique, ignoring case. It may not contain `,`, `(`, `)`, `|`, `:`, `/`, `+` or `&`, the word "and" on its own, or a person keyword (`away`, `next`, `goal`, `event`, `note`, `notes`, `left`, `rename`, `person`) as a word, and may not look like a mission id. `reserve` is kept for the shared outsider person.
- `away: <from>..<to> | <reason>`: whole days, both ends included. `<from>.. | <reason>` means the return is unknown; `<date> | <reason>` is a single day. The reason is a kind (vacation, sick, reserve duty, course), never private detail.
- `next: <mission id>[ | <planned start>]`: a mission meant for this person next.
- `goal: <text>[ | <by date>]`; `event: <from>[..<to>] | <text>` (a marker such as a course or a contract end; it is not an absence).
- `left: <date>`: the last day on the team. Empty for current members.
- The folder name is made from the name once, at creation (the mail `slug` rule, `-2` on a clash), and never changes. The `name` header is the truth.
- **Reserve.** People from outside the team are written `reserve/<name>` wherever a name goes (`people: me, reserve/Yossi`). The name after `reserve/` is free text with the same forbidden characters, and is not checked against person files. `people/reserve/person.md` (name `reserve`) is created in the change group that first writes a `reserve/` name; it holds only a name and notes, and changes that would give it absences, plans or `left` are refused. `reserve` alone is refused as a name on a mission. Reserve people are never away.

### Days and the work week

The work week is Sunday to Thursday, a constant in one place in `format.mjs`. Friday and Saturday do not count as days worked, and "back on" skips them. A person is away on a day inside one of their `away` ranges, or after their `left` date. Absences never split periods: who actually worked on a day is a period's names minus anyone away that day, computed when the files are read.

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
| `note` | `id`, `text` | Append text to the notes on a new line, starting with the day it was added and a colon (`2026-11-27: talk to Dana first`; the day is the server's today). A text that already starts with `YYYY-MM-DD:` gets no second date; `notes` adds no date. |
| `notes` | `id`, `text`, optional `expect`; or `id`, `find`, `replace` | Replace the whole notes, or replace the one place where `find` appears (refused when it appears nowhere or more than once; an empty `replace` deletes it). With `expect` (the text the editor started from), refuse if the notes changed meanwhile; the refusal carries `code: "notes-changed"` and the current `notes`, which the server passes through in its 400 answer. Line endings and trailing whitespace are ignored in the comparison. |
| `period` | `id`, `add` `{from,to}` or `set` `{index,from,to}` or `remove` `index` | Edit the work periods. An open period (no end) is refused on a mission that is not `working`, and a second open period is refused: `check` reports both, so they are never written. |
| `link` | `id`, `add` `{name,target}` or `remove` (index, or a name or target) | Edit links. A name matches regardless of case; it is refused when it matches no link or several. |
| `mail` | `id`, `add` `{subject,from,date,body,file?}` or `remove` (file name of the `.md` or of the original) | Add or remove a mail file. |
| `attach` | `id`, `name`, `bytes` | Attach a mail file (`.msg` or `.eml`): its original is saved beside a mail file read from it, as for a dropped mail. Only for callers inside the program (the command line, the drop routes); `bytes` must be a byte array, so the JSON of `/api/apply` cannot carry one. |
| `new` | `title`, optional other fields | Create a mission, last in importance, status `start` unless given. A `new` created as `working` or `blocked` follows the status rules below. |
| `blocked` | `id`, `add` `{from,to}`, `set` `{index,from,to}` or `remove` `index` | Edit the blocked ranges, like `period`. An open range is refused on a mission that is not `blocked`. |
| `person-new` | `name` | Create `people/<folder>/person.md`. Refused if the name is taken (checked against `person.md` files, ignoring case) or not allowed. |
| `person-set` | `name`, `field` (`left`), `value`, optional `expect` | Set a field; an empty value clears it. |
| `person-rename` | `name`, `to` | Change the `name` header, and the name in every mission's `people:` and `periods:`, in one change group. |
| `person-entry` | `name`, `kind` (`away`, `next`, `goal`, `event`), and `add` (fields), `set` (`{index, …}`) or `remove` (an index, or for `next` a mission id) | Edit repeated lines. `away` ends on or after its start; `next` names an existing open mission. |
| `person-note` / `person-notes` | as `note` / `notes`, with `name` instead of `id` (`person-note` is dated like `note`) | Append to, replace, or edit one place in the person's notes, with the same `expect` guard and `notes-changed` refusal. |

A person is named by `name`, matched ignoring case. `period` `add` and `set` also take `people`: an array of names, or `null` for unknown.

Names a change writes (adding to a mission's `people`, a `new` mission's `people`, setting a period's `people`) must be `reserve/<name>` or belong to a person file; the name is written as the person file spells it. A person has left once today is after their `left` date; they can't be added to `people`, nor named on a period that runs past their `left` date; naming them on periods that ended by then is allowed. The refusal reads "There is no person Dnaa on the team; add them with `person new: Dnaa`." Names already in a file are carried along untouched by splits, status changes and removals, so they never block an unrelated change.

Rules that follow a status change, and that keep who-worked-when without extra steps:

- Entering `working` opens a period starting today, unless one is open. It carries the current `people` names, or unknown names when `people` is empty.
- Leaving `working` closes the open period today.
- Adding or removing a person on a mission with an open period splits it: the open period ends yesterday and a new one opens today with the new names. If the open period started today or later, its names change in place.
- Entering `blocked` opens a blocked range from today; leaving `blocked` closes it today.
- Adding a person whose `next:` names this mission removes that line in the same group (`Dana next-: M-012 (now on it)`). Entering `done` removes every `next:` line for the mission (`Dana next-: M-012 (done)`).
- The board's "Add a period" sends an open period from today only for a `working` mission with none open; otherwise it sends a one-day period (today..today) to edit.
- Entering `done` removes the mission from the order; leaving `done` appends it.

Validation: the id exists, the field and value are allowed, dates are real dates, `move` targets an open mission other than itself. Errors are sentences a person can act on ("There is no mission M-099.").

### Change lines (text)

The text form a person types in the board and an agent passes to the command line. One change per line. A line that starts with `person new:`, or with one or more words followed by a person keyword (`away`, `next`, `goal`, `event`, `note`, `note edit`, `notes replace`, `left`, `rename`), an optional index or `add`/`remove`, and `:`, is a person line: the words are the person's name, looked up when the group is applied. Person lines are recognised before mission lines, so `Dana note: ask about M-003` is a note on Dana. A name that contains a mission id (`M-006 note: …`) never makes a person line. A repeated line's `away` reason is optional; a goal's text cannot contain `|`; an event's single day reads back with `to` equal to `from`; `Dana rename: Dana Levi` is a `person-rename`. Otherwise the first mission id in the line is the subject. `M-003 blocked add:` and `M-003 blocked remove:` are matched before the status words.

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
M-011 add reserve/Yossi      M-003 period 0 people: Dana, me        M-003 period 0 people: unknown
M-003 period add: 2026-11-10..2026-11-11 (Dana)
M-003 blocked add: 2026-11-16..2026-11-24  M-003 blocked 0: 2026-11-16..2026-11-20  M-003 blocked remove: 0
person new: Dana
Dana away: 2026-12-20..2027-01-03 | vacation   Dana away: 2026-11-27 | sick   Dana away: 2026-11-27.. | sick
Dana away 0: 2026-12-20..2026-12-24 | vacation  Dana away remove: 0
Dana next: M-012             Dana next: M-012 | 2027-01-04          Dana next remove: M-012
Dana goal: Run a design review | 2027-03-31   Dana goal remove: 0
Dana event: 2026-12-14..2026-12-16 | Kubernetes course              Dana event remove: 0
Dana note: prefers mornings  Dana note edit: mornings => afternoons  Dana notes replace: …
Dana left: 2027-01-31        Dana left: none                        Dana rename: Dana Levi
```

Position phrases mean the same as `rank`: "priority 3", "importance 3", "number 3", "#3", "third", "3rd", "third priority", "second most important", "third in importance" (ordinal words first to twentieth, or numbers with st, nd, rd, th), optionally after "is", "to", "move to", "make it" or "should be"; "top priority", "highest priority" and "the most important" mean the top, "lowest priority", "least important" and "last" the bottom. A bare number alone is not understood. `higher`, `more important` and `up` without a number mean one place; `lower`, `less important` and `down` the same downwards. Indexes of periods and links count from 0, as `show` prints them. In `mail:`, the fields are subject, sender, date and text, separated by `|`; only the subject is needed, a missing date is today, and the text after the third `|` is kept exactly. `note edit:` splits at the first ` => `; nothing after it deletes the found text. `attach:` takes a full path; the command line reads the file, the board's text box refuses it.

Parsing is forgiving about case, id spelling, and a trailing comma or full stop on commands; the text of a note, a title or a new mission is kept exactly as typed. Status words accepted: can start / ready / not started / unblocked; working / being worked on / in progress / started; partly done / partial / parked / paused; blocked / waiting; done / finished / closed. A line that cannot be understood returns a short error with three examples and changes nothing.

Each applied change is described by one line in the log's `lines`, in the canonical form shown in the JSON example above (`M-013 status: Can start → Blocked on someone`, `M-013 move above M-008`, `M-011 who+: Noa`, `M-006 note+: 2026-11-27: …` (the dated text, cut at 80 characters), `M-005 work started 2026-11-25`). People changes follow the same form: `person+: Dana`, `Dana left: empty → 2027-01-31`, `Dana away+: 2026-12-20..2027-01-03 (vacation)`, `Dana away: <old> → <new>`, `Dana away-: <old>`, `Dana next+: M-012 (from 2027-01-04)`, `Dana goal+: Run a review (by 2027-03-31)`, `Dana event+: 2026-12-14..2026-12-16 (Kubernetes course)`, `Dana note+: 2026-11-27: …`, `Dana notes: <old> → <new>`, `Dana next-: M-012 (now on it)`, `M-003 work period 2026-11-12.. split: Dana + Noa`, `M-003 work period 2026-11-25.. names: Dana + Noa` (a period that started today is renamed in place), `M-003 blocked from 2026-11-16`, `M-003 blocked until 2026-11-24`, `Dana name: Dana → Dana Levi (on 3 missions)`. Period edits read `M-003 work period added 2026-11-10..2026-11-11 (Dana)`, `M-003 work period 0 people: unknown → Dana, me`, `M-003 work period: <old> → <new>` (names included) and `M-003 work period removed <range>`; blocked edits read `M-003 blocked range added <range>`, `M-003 blocked: <old> → <new>` and `M-003 blocked range removed <range>`. When the open period's names are unknown, a split writes the mission's `people` as the new names; with none left it writes unknown names, never `()`. Naming a person on a period that is open or runs past their `left` date is refused; `reserve/<name>` is always allowed.

## Library (`app/lib/`)

- `store.mjs` — `readState(dataDir)`, `applyChanges(dataDir, changes, {by})`, `undoLast(dataDir, {by})`, `readLog(dataDir, limit)`, `checkData(dataDir)`. Reads the folder fresh on every call; holds nothing in memory between calls.
- `changes.mjs` — `parseChangeLine(text, state)` returning change objects or an error; pure functions that apply changes to a state and describe them. No file access.
- `format.mjs` — parse and serialise `mission.md`, `person.md`, mail files and `order.txt`; periods with names; the work week and day maths (`isAway(person, date)`, `backOn(person, date)`, `workdays(from, to, person)`).
- `history.mjs` — pure, no file access, works out from `readState` what the views and the command line show: per-person stretches with co-workers and absence days, idle and blocked gaps per mission, absence notes and "everyone away" warnings for a date, and the recent and full history lists. The board loads the same module, so they cannot disagree. It imports only `format.mjs` (which has no imports), so it runs in the browser. Main results: `personHistory` (state today, stretches with co-workers, away ranges, workdays worked and a lane each, plans with bar lengths, last 12 months, full list), `team` (one per person, `me` first, reserve last), `missionHistory` (stretches with who actually worked, blocked and idle gaps, plans, notes), `missionNotes`, `everyoneAway`, `leaverNotes`, `awayReport`.

`readState` returns `{ missions: [{id, title, status, length, people[], waiting, due, partners, periods[{from,to,people}], blocked[{from,to}], links[{name,target}], created, notes, mails[{name, subject, from, date, file, body}]}], order: [ids of open missions, cleaned], people: [{name, folder, away[{from,to,reason}], next[{id,from}], goals[{text,by}], events[{from,to,text}], left, created, notes}] }`. A period's `people` is an array of names, or `null` when unknown.

Settled while building it:

- A change object names its kind in `type` (`{type:'set', id, field, value}`).
- `parseChangeLine(text, state)` returns `{ok:true, changes}` or `{ok:false, error}`; `parseChangeText` does the same for several lines.
- `applyChanges` and `undoLast` return `{ok:true, lines, state, created, time}` or `{ok:false, error}`. A group that changes nothing returns `ok` with empty `lines` and writes nothing.
- `readLog` returns the newest entries first. `checkData` returns `{ok, problems:[sentences], warnings:[sentences]}`; `ok` depends on problems only. Problems are states no change writes: a broken header, duplicate person names, `status: blocked` without an open blocked range or the reverse, an open period on a mission that is not `working`. Warnings are states normal use produces: names without a person file, a person who has left (or leaves) still on an open mission (`Dana leaves on 31 Jan and is still on M-003`), overlapping absences of one person, an open-ended absence that started more than 5 workdays ago.
- Undo of `person-new` removes the then-empty person folder, as for `new`.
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
node app/missions.mjs [--data <dir>] list [--status <s>] [--length <l>] [--all]
node app/missions.mjs [--data <dir>] show <id> [--json]
node app/missions.mjs [--data <dir>] find <words> …
node app/missions.mjs [--data <dir>] apply "<change line>" ["<change line>" …] [--by <name>]
node app/missions.mjs [--data <dir>] undo
node app/missions.mjs [--data <dir>] log [-n <count>]
node app/missions.mjs [--data <dir>] check
node app/missions.mjs [--data <dir>] people
node app/missions.mjs [--data <dir>] person <name> [--json]
node app/missions.mjs [--data <dir>] away [--days <n>]
node app/missions.mjs [--data <dir>] backup [--to <dir>] [--keep <n>]
node app/missions.mjs [--data <dir>] password
```

`people` prints one line per person: name, today's state (away until…, left), missions now. `person` prints the profile, absences, plans, the last 12 months of work in detail (each stretch with dates, co-workers and workdays) and the full list of missions ever worked on; `--json` prints the same as one object. `away` lists who is away today and in the next `n` days (default 14), then the "everyone away" warnings. `show <id>` also prints period names, blocked ranges, absence notes, and the people who have it in `next:`. The agent guide treats vague phrases such as "after New Year" as no date: it writes the `next:` line undated and says so. `check` prints warnings after problems and still exits 0 when there are only warnings.

`find` is how an agent turns "the mission about X" into an id. It looks for each word (ignoring case and filler words such as "the" or "mission") in the title, people, waiting on, partners, links, notes and mails of every mission, done ones included. It prints at most eight matches, most words matched first, then title matches before other places, then importance; each line is position, id, status, title and where the words were found. No match prints `No mission matches "…".`; both exit 0. `show --json` prints the mission as `readState` returns it, plus `position` (1-based, `null` when done), as one JSON object. `list --all` adds done missions after the open ones. Change lines of one `apply` call are parsed without checking ids first, so a later line can name a mission an earlier line creates; the store checks ids as it applies the group.

`list` prints one line per open mission in importance order: position, id, status, length, people, due, title. `apply` prints the log lines it produced and, after a move, the three missions on each side of the moved one. All lines of one `apply` call are one change group. Exit code 0 on success, 1 on a refused change with the reason on stderr.

## Server (`app/server.mjs`)

`node app/server.mjs [--data <dir>] [--port 4173]`. Listens on 127.0.0.1 only. Rejects requests whose `Host` is not `localhost` or `127.0.0.1` (with the port), and rejects POSTs whose `Origin` header is present and not the server's own.

| Route | Does |
|---|---|
| `GET /` and static files | Serves `app/public/`. |
| `GET /api/state` | `{ missions, order, people, today, log }`, where `log` is the newest 50 entries without their `files`, and `today` is the server's day (`MISSIONS_TODAY`, else the clock), so the board and the command line agree on it. |
| `GET /lib/history.mjs`, `GET /lib/format.mjs` | Serve those two library files to the board, which loads them as ES modules. Any other name under `/lib/` is a 404. |
| `POST /api/apply` | Body `{changes:[…]}` or `{text:"…"}`; `by` is `board`. Returns `{ok:true, lines, state}` or `{ok:false, error}` with status 400. |
| `POST /api/undo` | Undoes the last change. Same response shape. |
| `GET /api/events` | Server-sent events; sends `changed` when anything under the data folder changes on disk, so edits made by an agent show up without a reload. The server detects changes two ways: one `fs.watch` per folder (never `recursive`, never per file: Linux's recursive watch follows inodes and goes blind to a file once an atomic write has replaced it by rename; a folder watch sees renames and in-place writes alike, on Linux and Windows), and a one-second poll of every file's name, mtime and size as a backstop. A change the watches already reported is folded into the poll's baseline, so it is not reported twice. |
| `GET /files/<id>/mails/<name>` | Serves an original mail file. |
| `POST /api/missions/<id>/mails?name=<file>` | Attaches a dropped `.msg` or `.eml` to a mission. Raw `application/octet-stream` body, 25 MB limit. Returns `{ok, lines, id, mail, file, state}`. |
| `POST /api/open` | Opens a file with the system's default program, as a double-click would. Body is `{id, link:<index>}`, `{id, mail:<file name>}` or `{id, note:<path in the notes>}`; the server looks the target up in the mission and never accepts a bare path. Requires an `Origin` header equal to the server's own. Only absolute paths; program and script extensions are refused; opened with `explorer.exe` (Windows), `xdg-open` or `open`, as one argument, never through a shell. |
| `POST /api/mails/new?name=<file>` | Creates a mission from a dropped mail (status `start`, length `short`, title = subject) with the mail attached. |

The login routes (`GET /login`, `POST /api/login`, `POST /api/logout`) are described under Protection.

A wrong method on a known route is a 405. `POST /api/undo` needs no body.

Ids and file names from requests are validated against the pattern and resolved inside the data folder; anything else is a 400.

## Dropped mails

`app/lib/mailfile.mjs` reads subject, sender, date and plain text out of the bytes of an `.eml` (MIME) or `.msg` (Outlook compound file) without any package: `parseMailFile(name, bytes)` returns `{ok:true, subject, from, date, body}` or `{ok:false, error}`. Anything else, and any damaged file, is refused with a sentence.

`attachMail(dataDir, {id|null, name, bytes}, opts)` in the store saves the original under its cleaned name (a suffix `-2`, `-3` on a clash), writes the `.md` beside it with `file:` naming the original, and logs one change group; `applyChanges` does the same for each `attach` change of a group. The log entry lists `originals: {path: {size, sha256}}`; undo removes them and refuses if one changed. A mail without a date gets today's date. Dates are taken in the machine's local time zone.

On the board, a drag carrying files is a mail drop (told apart from a card drag by `dataTransfer.types`): on a card or a mission page it attaches, anywhere else on the board or on the "Drop a mail here to start a mission" strip it starts a mission.

## Running on the work machine

- `start.cmd` checks for Node.js, picks the data folder (`MISSIONS_DATA`, else `%USERPROFILE%\missions-data`, created empty on first run), asks for a password when `password.txt` is missing, makes the daily backup, starts the server on port 4173 and opens the browser.
- `node app/missions.mjs backup [--to <dir>] [--keep <n>]` copies the data folder once per day to a `backups` folder beside it (never inside it), under a dated name, and keeps the newest 14. A copy is made under a temporary name and renamed when complete.
- `scripts/bundle.sh [--ref <ref>] [--out <dir>]` builds the zip for the work machine: a clone of the committed ref (default `main`) checked out as `main`, with history, no other branches and no remote, written to `dist/team-lead-missions-<date>-<sha>.zip`. Before zipping it checks that the checkout is clean, the entry files and `sample-data/` are there, `.cmd` / `.bat` files are CRLF, and `data/`, `backups/`, `.claude/` and `CLAUDE.local.md` are absent. A change that alters what the work machine needs updates the script and this line together.
- `README.md` is for the person; `AGENT-GUIDE.md` is the complete instruction for the AI agent on that machine. A test runs every command in the guide against the sample, so the guide cannot drift from the tool.

## Board (`app/public/`)

The prototype, ported:

- State comes from `GET /api/state`; every drag or edit sends changes to `POST /api/apply` and re-renders from the returned state. A refused change shows its error and leaves the board unchanged.
- Five layouts (by status, by length, by importance, team timeline, mission timeline), the done bar (hidden in the two timelines), the mission page with notes, mails and links, people, periods and the importance box, dark mode, "change by text", "what changed" with undo.
- New in the real board: a "New mission" button, and live refresh from `/api/events`.
- Partners and who we wait on: cards show a line `waiting on Dana in Legal · with Legal, Finance` (partners stay free text), and the mission page has a status line above its sheets: `Blocked on someone · waiting on Dana in Legal · with Legal, Finance`. Empty parts are left out; `waiting on` shows whenever set, whatever the status.
- People on cards and the mission page: `Dana away, back Sun` (the first workday after the absence, a short weekday within 7 days, else `back 4 Jan`; `back unknown` for an open end), `Dana away from Tue` for an absence starting within 7 days, `Planned for Dana (from 4 Jan)`, `Dana leaves on 31 Jan and is still on M-003`, and, in the warning style, `Everyone on it is away 28–31 Dec`: two or more people on the mission (none from reserve) all away on the same workday within the next 14 days (days after a `left` date don't count here; the leaving note covers them), for `working` missions and other open missions due in that window. Reserve names show as `Yossi (reserve)`.
- On the mission page every name opens the person page, each period shows its names, an unknown one shows "who?" with an inline editor, and the mission's own row of the mission timeline covers its whole life (its first day, from `created` or the first period or `blocked:` range, to today, or to its last day of work once done; at least four weeks wide, and longer to hold a planned start; "Not started yet" when it has no history). "Add a person" suggests only current members.
- A **Team** button beside "New mission" lists every person with today's state and has "Add a person". The **person page** opens from any name or from `#person=<name>`: profile and today's state, plans, the last 12 months as lanes (missions, absences, plans), recent history in detail, the full history list, and notes with the same two-edits guard. The reserve page lists every mission outside people worked on and the names seen.
- Two more layouts beside by status, length and importance, both inline SVG drawn by the board's script (no library), in the board's colours and dark mode, spanning the last 12 months plus the next 8 weeks, opening scrolled so today is in view, with a today line and the future shaded. Zoom is "3 months" (the default: about 12 px a day, so roughly three months show at once and the rest scrolls) or "1 year" (about 2.5 px a day, the whole range at once); weeks are marked with their Sunday date when days are wide. The row names stay in a column beside the scrolling plot. Hover shows details (an SVG title); clicking a bar opens the mission and a name the person page.
  - **Team timeline:** a row per current member (`me` first, then by name; people who left but worked in range dimmed), then one reserve row labelled `M-003 · Yossi`. Parallel missions stack as sub-lanes. Work bars in a colour stable per mission id, labelled with the id; absences hatched (not labelled, the hover says the kind), also over work bars; events dashed with ★; a bar too short for its label is labelled beside it in the reserve row; dated `next:` plans as dashed bars lasting the mission's length (short 2 weeks, medium 4, long 8, or to its due date if sooner), marked overdue once their date has passed; undated ones as chips after the name.
  - **Mission timeline:** a row per mission open or worked in range, open ones in importance order, then done ones by their last day of work. Bar thickness is the number of people who actually worked, names written on the bar when they fit, unknown names grey "who?", idle gaps dotted with their length in days, blocked ranges dashed in the blocked colour, planned starts dashed. The next 14 days' "everyone away" warnings are listed above. Each row's name is followed by its status and due date, with "no work yet" for an open mission with no period.
- **Fixing dates by dragging**, on the team timeline, the mission timeline, a mission's own row and the person page's lanes. Press on a bar and move it to shift its dates; press near its left or right end (the outer 6 px, or a third of a narrow bar) to stretch or shorten it. The pointer shows `grab` over a bar and `ew-resize` over an end. Dates snap to whole days (calendar days, weekends included) and the bar follows the pointer while it moves. Releasing sends one change group through `/api/apply`, so it is logged and undone like any other:
  - a work bar sends `period` `set` `{index, from, to}` (the period's own index in `periods:`);
  - an absence sends `person-entry` `set` `{kind: away, index, from, to}`;
  - a blocked range (mission timeline and a mission's own row) sends `blocked` `set` `{index, from, to}`;
  - a dated `next:` plan sends `person-entry` `set` `{kind: next, index, from}`. Its length is worked out from the mission, so a plan moves but has no right end to stretch; its left end changes the start.
  - An open end stays open: moving an open work period or absence changes only its start, and it has no right end to drag. Idle gaps, events, the "left" marker and hatching drawn over a bar are not draggable. A bar whose real start or end lies outside the 12-month window has no handle on that end.
  - **Another person.** On the team timeline, dropping a work bar on another current member's row also changes who worked it: the row's person it came from leaves the period's `people`, the person dropped on joins (nothing changes in the names if they are already on it), sent in the same `period` `set` as `people`, together with any date change made in the same drop. A bar of the reserve row only moves in time; a drop on the reserve row, or on the row it came from, changes no names.
  - **Changed meanwhile.** Before sending, the board reads the server's state and checks that the entry the bar was drawn from still has the dates (and, for a work bar, the names) it was drawn with. If not (an agent changed the files while the bar was held), nothing is sent: the bar snaps back, the board shows "The data changed, try again." and redraws from the fresh state.
  - **Entry numbers.** Each absence, plan, goal and event the state gives for a person carries `idx`, the number of its raw line among that key's lines in `person.md`, which is what `person-entry` counts by; lines that cannot be read are skipped in the list but still counted. The board uses `idx` for dragging and for the remove buttons.
  - The start of an open bar (no end date) can be moved to any day: it has no end to cross.
  - A click without movement (under 4 px) does what it did before: it opens the mission or the person. A drop that changes nothing sends nothing. A refused change snaps the bar back and shows the error in the board's red message line; a drop never changes the board without the server's answer. A bar counts as held from the press, not from the first move, and a state fetch that is already on its way when the bar is pressed is not drawn either: refreshes from outside wait until the release, so the bar being measured or pressed is never replaced under the pointer.
- The board's script is an ES module (`board.js`), with the bar dragging in `drag.js`, with the SVG drawing in `lanes.js` (`drawLanes` for lanes, `drawMissionRows` for the mission timeline and a mission's cycle row: plain data in, markup out) and the data for the timelines in `timelines.js`, so the person page and both timelines draw the same way. Mission colours are CSS variables `--m0`..`--m7`, chosen by mission id, so dark mode follows. "Today" on the board is the `today` the server sends.
- On the person page the profile's `left` date is edited like a mission field (`person-set`); absences, `next:` plans, goals and events are added and removed with `person-entry` changes; the person page's notes use `person-notes` with the same `expect` guard. Paths in a person's notes show "Copy path" but no "Open" (the server opens only paths found in a mission). A mail dropped on a person page is ignored.
- The theme choice, the chosen layout and the timeline zoom stay in the browser's local storage; nothing else does.
- The notes editor sends the text it started from. If the notes changed elsewhere meanwhile, the board shows both texts with "Keep mine", "Keep the other" and "Put the other below mine", and never drops what was typed. Leaving the page saves unsaved notes through the same guard.
- No external resources: no CDN, no web fonts.

## Protection

Decided 2026-11-27. The data folder relies on the Windows login and disk encryption. On top of that, the board asks for a password; the command line does not, because it already needs the Windows login and the agent must be able to use it.

- `node app/missions.mjs [--data <dir>] password` sets or resets the password. It asks twice on the terminal without echoing (raw-mode input, no packages, so it also works in Windows cmd; when stdin is not a terminal it reads the two lines from stdin, which is how tests drive it), and needs no old password (a reset is as trusted as the Windows login). It stores a salted `scrypt` hash (`node:crypto`) in `<data>/password.txt` as `scrypt:<N>:<salt hex>:<hash hex>`. The file is never logged in `changes.jsonl`, never touched by undo, and is copied by the backup like any other file. The server reads the file at every login, so a reset counts at once without a restart; the file watcher ignores it.
- `start.cmd` runs `password` when `password.txt` is missing, before starting the server.
- The server refuses to start when `password.txt` is missing, saying which command to run.
- Every route except `GET /login`, `POST /api/login` and the login page's own static files needs a session cookie. Without it, `/api/*` and `/files/*` answer 401 and pages redirect to `/login`. `POST /api/login` with `{password}` sets a random 32-byte session token in an `HttpOnly; SameSite=Strict; Path=/` cookie with no expiry date (it ends when the browser closes); sessions live in the server's memory, so restarting the server logs everyone out. A wrong password answers 401 after a one-second delay. `POST /api/logout` ends the session; the board has a "Lock" button beside the theme switch, and ending a session closes its event stream. The login page is `public/login.html` with `login.js` and the board's stylesheet (the only files served without a session); it has a password field and says that a forgotten password is reset with the command on this machine. The board treats a 401 at any time (for example after a server restart) as "go to the login page".
- The existing Host and Origin checks stay; `POST /api/login` follows the same Origin rule as other POSTs. These checks run before the session check, so a POST from another site is a 403, not a 401.
- Not decided yet: a way to erase one person from `changes.jsonl` and the backups (it would break undo for those entries). Until then, absences hold only a kind.
- A later version for the private network replaces the password with LDAP login and admin and user rights; see TODO.md.

## Testing

`node --test app/test/` runs everything. Tests copy `sample-data/` to a temporary folder and never write into the repository. The board is checked by a script that starts the server on a temporary copy, drives the page in headless Chrome with scripted events, and prints PASS or FAIL per check.

## Later

Erasing a person from the log, LDAP login for the private network, import of the existing OneNote page. See [TODO.md](TODO.md). The reasoning behind people is in [the people design](superpowers/specs/2026-11-27-people-design.md).
