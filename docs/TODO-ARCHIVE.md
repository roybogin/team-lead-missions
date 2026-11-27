---
doc: todo-archive
purpose: finished tasks, newest last
---

# TODO archive

## Brainstorm the mission model — 2026-11-25
Outcome: the Jira plan was dropped. The project is now a private mission board over plain files, with a local server for dragging and a command line for an AI agent; see DESIGN.md. Three Jira-era tasks (Jira permissions, two-week Jira pilot, GLM helper through a Jira MCP server) were removed as no longer relevant. Checked: the user tried `prototype/board.html` and called it "awesome for an initial product".

## Build the file store and the change engine — 2026-11-25
Outcome: `app/lib/format.mjs`, `changes.mjs` and `store.mjs` read and write the data folder, apply change groups atomically, log them and undo them; `sample-data/` holds the 15 invented missions. Built by an Opus agent. Checked: `node --test app/test/` passes 50 of 50, and a separate 31-check acceptance script written only from DESIGN.md passes (text changes, CRLF and unknown-key round trip, invalid group writes nothing, undo of new missions and mails, undo refused after an outside edit). Not run on Windows or Node 18/20.

## Build the command line — 2026-11-25
Outcome: `app/missions.mjs` with `list`, `show`, `apply`, `undo`, `log`, `check`; several change lines in one `apply` form one group, and a later line may name a mission an earlier line creates. Built by a Sonnet agent. Checked: 11 tests pass; by hand I created a mission and moved it in one call, confirmed a bad second line leaves the files unchanged with exit code 1, a stale "blocked -> done" is refused, Hebrew text, quotes, `|` and a Windows path survive, and two undos restore the sample. Not run on Windows.

## Build the local server — 2026-11-25
Outcome: `app/server.mjs` serves the board folder, state, apply, undo, change events and mail files on 127.0.0.1. Built by a Sonnet agent; I fixed one defect it missed (undo refused an empty request body) and added a test. Checked: 12 tests pass; by hand, 14 path-traversal attempts returned 400 or 404 with no file content, a wrong Host and a foreign or null Origin got 403, the server was not reachable on the LAN address, and a file edited on disk produced a change event. The polling fallback for file watching and Windows are unverified.

## Port the board to the server — 2026-11-25
Outcome: `app/public/` holds the board (three layouts, done bar, mission page, dark mode, change by text, log with undo) reading and writing through the server, plus a "New mission" button, live refresh when an agent changes files, and the open mission in the URL. Built by a Sonnet agent, which also fixed a prototype bug where the drop line could swallow a drop. Checked: `node app/test/ui-check.mjs` passes 17 of 17 in headless Chrome using real pointer drags, verifying each action on the page and in the files; I reran it and looked at the screenshots. Unverified: the "disconnected, retrying" path, the phone-width layout, and any browser other than Chrome.

## Drag a mail into the mission board — 2026-11-25
Outcome: a `.msg` or `.eml` dropped on a card or a mission page is attached (original saved, subject, sender, date and text read out of it); dropped elsewhere on the board it starts a new mission. Built by an Opus agent, including a reader for Outlook's compound-file format with no packages. Checked: 116 tests and 21 browser checks pass, with file drops driven through Chrome's DevTools Protocol; the agent parsed 13 real public `.msg` files correctly; I ran two further real `.msg` files it had not seen and a hand-made windows-1255 multipart `.eml` through the parser and got the right subject, sender, date and text, and damaged or wrong files were refused with sentences. Unverified: a live drag out of Outlook into the browser, which needs the work machine.

## Make it easy to run on the work machine — 2026-11-25
Outcome: `start.cmd`, `README.md`, `AGENT-GUIDE.md`, daily backups (`app/lib/backup.mjs`, `backup` command, newest 14 kept). Built by a Sonnet agent. I changed change-line parsing so a note or title keeps its final full stop, and made the command line survive output cut short by a pipe. Checked: backup tests pass (byte-identical copy, once a day, oldest removed, non-date folders untouched); a test runs all 27 commands in the guide against the sample; I ran `backup` twice by hand. Unverified: `start.cmd` has never run on Windows; the agent's line-by-line walk-through found one known flaw (a data folder at a drive root such as `D:\` is mishandled).

## Open file links and mail originals from the board — 2026-11-25
Outcome: "Open" buttons beside "Copy path" on links and note paths, and "Open in mail program" on mail originals, through a new `POST /api/open` that only opens targets found in the mission's own data. Built by a Sonnet agent. Checked: 126 tests and 23 browser checks pass; I sent 31 hostile link targets (scripts and programs in many spellings, alternate data streams, device paths, relative paths, `shell:` and `javascript:` schemes, quote and comma injection) and 15 malformed requests with a recording opener, and the only target opened was the one legitimate share path, passed as a single argument. Unverified: `explorer.exe` itself on Windows.

## Guard against two edits of the same notes — 2026-11-25
Outcome: the notes editor sends the text it started from; if an agent changed the notes meanwhile, the save is refused and the board shows both texts with three choices instead of overwriting. Built by a Sonnet agent. Checked: 130 tests and 28 browser checks pass; by hand, against a CRLF mission file, a stale save was refused with the agent's line still in the file, a save with the fresh text succeeded and kept CRLF and the header, and a save without `expect` still works. Unverified: the browser's own Back button with unsaved text, and the notice when the live connection is down.

## Let GLM make every kind of change from one instruction — 2026-11-26
Outcome: new change lines for removing a link (by name or number), adding, changing and removing work periods, adding and removing a mail (by its file or its original's name), attaching a saved `.msg`/`.eml` by path (`attach:`, inside any `apply` group, one undo removes the original too), replacing the notes and editing one place in them (`note edit: old => new`). `show --json` prints a mission exactly; `show` now names each mail file. DESIGN.md has the new `attach` change and the line forms; AGENT-GUIDE.md shows every line and a worked example of one dictated sentence turned into five lines in one `apply`.
Checked: `node --test app/test/` — 139 pass. The guide test runs every guide command on the sample and a new test fails if any kind of change has no line in the guide. Ran the worked example by hand: all five changes applied, `check` OK.

## Let the agent take plain speech, not mission numbers — 2026-11-26
Outcome: no redesign needed, since GLM runs commands. Added `find <words>` (searches titles, people, partners, links, notes and mails, best match first, with where it matched), relative moves (`higher`, `lower`, `up 2`, `down 1`, `more/less important than M-001`), and a guide section that maps what the person says to change lines, with rules for "higher" without an amount and for "that mission".
Checked: `node --test app/test/`: 142 pass, and the guide test runs every new example. By hand, `find "the thing with Yael about logins"` puts "Fix the flaky login test" first.

## Understand plain position phrases without GLM — 2026-11-26
Outcome: "M-009 is third priority", `priority 3`, `3rd`, `#3`, "second most important", "top priority", "last" and ordinal words up to twentieth now place a mission, with or without "is", "to", "make it", "should be". The "Not understood" hint is down to three examples. Built by a Sonnet agent. Checked: 146 tests pass; my own 41 phrasings parsed as intended, including that a note or title containing "priority 3" or "third" is left alone and a bare number is still refused; the full error for a nonsense line is 106 characters.

## Stop "add period" from opening a period on a mission nobody works on — 2026-11-26
Outcome: the board's "Add a period" sends a one-day period unless the mission is being worked on with none open, and the change engine itself now refuses an open period on a mission that is not `working`, so no caller can write what `check` reports as a problem. Built by a Sonnet agent. Checked: 29 browser checks pass twice, including a new one that adds a period on a blocked mission and runs `check`; by hand, an open period on a blocked mission and a second open one on a working mission were refused with sentences and the files stayed clean. Not shown: that the new browser check fails on the old board.

## Make the browser checks steady on a busy machine — 2026-11-26
Outcome: check 6 read the confirmation before the page had the server's answer and now waits for it; the failure of check 17 was a consequence of that one; every wait in `ui-check.mjs` now lasts at least 12 seconds before giving up, which costs nothing when the condition holds. Checked: twenty runs, five at a time to load the machine, all passed 29 of 29.

## Fold the people design into DESIGN.md — 2026-11-27
Outcome: DESIGN.md now holds person.md, named periods, `blocked:`, reserve, the work week, the new changes, change lines and log lines, the status rules that keep history, `checkData` problems and warnings, the `people`/`person`/`away` commands, `/lib/history.mjs`, and the board's people notes, team list, person page and two timelines. The spec is marked `approved (trial)`: the user approved it for a test trial.
Checked: read the spec section by section against the new DESIGN.md text.

## Store people: person files and their changes — 2026-11-27
Outcome: `people/<folder>/person.md` parsed and written in `format.mjs`, loaded in `store.mjs`, `people` in `readState`; `person-new`, `person-set`, `person-entry`, `person-note(s)` changes and their lines; `reserve/<name>` creates the reserve person; mission `person` add refuses unknown and departed names; `checkData` returns problems and warnings. Sample has me, Amir, Noa, Yael and reserve (M-005 has `reserve/Yossi`). `Dana rename:` is parsed but refused until the next task.
Checked: `node --test app/test/` 165/165; `check` OK on a sample copy; `person new: Rina` + `Rina away: …` then `undo` left the copy identical (`diff -r`, without changes.jsonl); browser checks 29/29.

## Record who worked in each work period — 2026-11-27
Outcome: periods carry names (`(Dana, Noa)`, unknown without parentheses, `()` for nobody); entering `working` opens a named period; adding or removing a person splits the open period (renames in place the same day); new `blocked:` field kept by the status rules, with `blocked` add/set/remove lines and a `check` problem when out of step; `period … people:` lines; `next:` dropped when the person is added or the mission is done; `Dana rename:` across all missions; leavers refused on periods past their `left`. Sample periods have names (M-001, M-014 and M-007's first period stay unknown); M-003, M-008, M-012 have blocked ranges.
Checked: `node --test app/test/` 188/188, including undo of a split and of a rename; `check` OK on a sample copy; browser checks 29/29.

## Give the agent people commands — 2026-11-27
Outcome: pure `app/lib/history.mjs` (person and mission history, absence notes, everyone-away, leaver notes, plans, lanes); `people`, `person <name> [--json]`, `away [--days n]` commands; `show` prints period names ("who?"), blocked ranges and people notes; `find` matches period names; AGENT-GUIDE.md has a People section. Vague dates ("after New Year") become an undated `next:` and the agent says so.
Checked: `node --test app/test/` 204/204 including the guide test. "Noa has reserve duty from the 20th for three weeks" on 2026-11-27 → `Noa away: 2026-12-20..2027-01-09 | reserve duty` (20 Dec is a Sunday, back Sun 10 Jan), applied on a sample copy.

## Show absences and people on the board, and build the person page and team list — 2026-11-27
Outcome: `/api/state` carries `people` and `today`; `/lib/history.mjs` and `/lib/format.mjs` are served to the board, which is now an ES module and uses the same code as the command line. Cards and the mission page show absence notes, the everyone-away warning, leaver notes and plans; names link to the person page (`#person=<name>`, any letter case); a "who?" period is filled in on the mission page; "Add a person" suggests current members. The person page has the profile (editable `left`), plans, absences, the last 12 months as three SVG lanes (`app/public/lanes.js`, reusable by the timelines), recent and full history, and notes with the two-edits guard; the Team button lists everyone and adds a person; the reserve page lists outsiders. Checked: `node --test app/test/` and `node app/test/ui-check.mjs` (37 checks, fixed date 2026-11-27) pass; I looked at the light and dark screenshots.

## Build the team timeline view — 2026-11-27
Outcome: a "Team timeline" layout beside the other three (mockup A), inline SVG from `lanes.js` and `timelines.js`: a row per current member (`me` first, then by name; leavers who worked in range dimmed), one reserve row labelled `M-005 · Yossi`, sub-lanes for parallel missions, bars in a colour stable per mission id, absences hatched also over work bars, ★ events, dated plans as dashed bars (red when overdue), undated plans as chips after the name, a today line, the future shaded, hover details, click a bar for the mission and a name for the person page. Last 12 months plus next 8 weeks, opening with today in view; zoom 3 months (default) or 1 year, remembered in local storage. Absences carry no text on the bars; the hover names the kind. Checked: browser check 38 on the sample (rows, bars, covers, events, plans, chips, reserve label, today in view in both zooms, click a bar, click a name); screenshots in light and dark looked right.

## Build the mission timeline view and each mission's cycle — 2026-11-27
Outcome: a "Mission timeline" layout (mockup B) with a row per open mission (importance order) then done ones worked in range (latest first), bar thickness as the people who worked, names on the bar when they fit, grey "who?" for unknown, dotted idle gaps with their days, dashed red blocked ranges, dashed planned starts, and the next 14 days' everyone-away warnings above; the same range and zoom as the team timeline. The mission page has a "Cycle" sheet with its own row over its whole life. Checked: browser checks 39 and 40 (row order, thickness, "who?", M-003, M-008 and M-012 show a `.blocked` element and no `.idle` one, M-007 shows idle gaps, warnings above, cycle row on M-003 and M-007, "Not started yet" on M-001, layout and zoom survive a reload); 205 unit tests and 40 browser checks pass, twice.

## Send the board's text box to GLM — dropped 2026-11-27
Outcome: dropped. The user talks to GLM in T3 or a terminal, which changes missions through the command line; the board's box keeps its fixed phrases.
Checked: user's answer, 2026-11-27.

## Decide how the data folder is protected — 2026-11-27
Outcome: Windows login plus a password on the board (the command line stays open for the agent), reset from the command line. Rules in DESIGN.md "Protection". Erasing a person from the log is left for later; LDAP login with admin and user rights comes with the private-network version.
Checked: user's answers, 2026-11-27.

## Lock the board with a password — 2026-11-27
Outcome: `node app/missions.mjs password` stores a salted scrypt hash in `<data>/password.txt` (`app/lib/password.mjs`); the server refuses to start without it; everything except the login page, `login.js` and `board.css` needs the session cookie (401 for `/api/*` and `/files/*`, redirect to `/login` for pages); a "Lock" button beside the theme switch; the board goes to the login page on any 401; `start.cmd` asks for a password on the first run. DESIGN.md gained a few details (reset counts without a restart, logout closes the event stream, the Origin check runs before the session check). Existing server tests and browser checks log in with a helper, with no bypass in the product code.
Checked: `node --test app/test/` passes 218 of 218 (13 new, in `password.test.mjs`: right and wrong password, 401 without a cookie, redirects, logout, a hash from piped input, no start without the file, backup, undo and check with the file there); `node app/test/ui-check.mjs` passes 42 of 42 five times in a row (new checks 38 and 39: log in, Lock, back to the login page, and a deleted cookie mid-session). Unverified: the hidden prompt on a real terminal and in Windows cmd (only the piped path is tested), and `start.cmd` on Windows.

## Show partners and who we wait on beside the status — 2026-11-27
Outcome: cards show a `waiting on … · with …` line and the mission page a status line `Blocked on someone · waiting on Dana in Legal · with Legal, Finance`; empty parts are left out; DESIGN.md updated first. Built by a Sonnet agent. Checked: a browser check reads both on M-003's card and page (sample data already had both fields).

## Date every added note — 2026-11-27
Outcome: a note added with `note` or `person-note` (board, agent command line, change line) starts with the day it was added, such as `2026-11-27: talk to Dana first`; the log line shows the same dated text; `notes` and `person-notes` add no date. DESIGN.md's `note` row and log line changed first, and AGENT-GUIDE.md says not to type the date. Checked: unit tests show the date on a mission note and a person note on a fixed today, and a later note under another injected today; `node --test app/test/` passes. `node app/test/ui-check.mjs` passes fully; a text that already starts with a date is not dated twice.

## Fix mistakes by dragging on the timelines — 2026-11-27
Outcome: on the team timeline, the mission timeline, a mission's own row and the person page lanes, a bar is dragged to shift its dates and by either end to stretch or shorten it (whole days); on the team timeline a work bar dropped on another member's row swaps who worked it. Work periods, absences, dated `next:` plans (move only, their length comes from the mission) and blocked ranges send the existing `period`, `person-entry` and `blocked` changes through `/api/apply`, so each is logged and undone; a refused drop snaps back and shows the error; a click without movement still opens. No new change type. Rules in DESIGN.md "Board" (`app/public/drag.js`; `history.mjs` now returns each period's, blocked range's and plan's index). Checked: `node --test app/test/` passes 219 of 219; `node app/test/ui-check.mjs` passes 44 of 44 (new checks 41 and 42: stretch, shorten, absence, plan, move to another person, shared bar, blocked range, person page, click, a refused drop; each seen in the files and undone back to the identical data folder), also four runs at once. Unverified: touch input, Windows.
