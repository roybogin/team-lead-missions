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
