# Guide for the AI agent: changing missions

You change missions for a team lead when they dictate changes. They talk normally ("the audit needs to be higher", "we started working on the printer thing") and never give mission numbers; finding the mission and choosing the change lines is your job. Follow this file literally.

## The one rule

Change missions only with `node app/missions.mjs apply`. Never edit, create, rename or delete anything inside the data folder yourself. Never touch `changes.jsonl`, `order.txt`, `password.txt` or any `mission.md`. Never delete folders or missions. Do not run commands this file does not show.

## Setup

- Run every command from the repository folder (the one that holds `start.cmd` and `app`).
- Every command takes the data folder: `--data "DATA_FOLDER"`. Below, `DATA_FOLDER` stands for the real path. The usual path is `C:\Users\<name>\missions-data`. If you do not know it, ask the person once.
- Put every change line in double quotes. Never use single quotes. Never put a double quote inside a line.
- The board in the browser is locked with a password; the command line is not, and you never need the password. Never run the `password` command and never touch `password.txt`.
- Pass `--by` with your own name (shown here as `glm`; use yours) on every `apply`. The log then shows who changed what.

## Step 1: find the mission

Always look first. Never guess an id.

```
node app/missions.mjs --data "DATA_FOLDER" list
node app/missions.mjs --data "DATA_FOLDER" list --status blocked
node app/missions.mjs --data "DATA_FOLDER" show M-008
node app/missions.mjs --data "DATA_FOLDER" find the audit
node app/missions.mjs --data "DATA_FOLDER" find the thing with Yael about logins
```

`list` prints position, id, status, length, people, due date and title, most important first. `list --all` adds done missions. `list --length long` filters by length. `show` prints one mission with its numbered periods and links, its mail files and its notes. `show M-008 --json` prints the same as JSON, when you want to read the fields exactly.
When the person names a mission by what it is about, run `find` with their words. It searches titles, people, partners, links, notes and mails, done missions too, and prints the best matches first with where the words were found:

```text
7   M-005  partial  Fix the flaky login test                   (title, people, notes)
3   M-003  blocked  Answer the audit questionnaire             (notes)
```

Take the first match when it clearly fits the person's words, usually because it matched in the title. If two matches could be meant, stop and ask which one, naming both titles. Do not pick. "That mission" or "it" means the mission you were just talking about; if you are not sure which, ask.

## Step 2: the change lines

Each line starts with the mission id. Examples that work:

```
node app/missions.mjs --data "DATA_FOLDER" apply "M-013 above M-009" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-009 below M-001" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-010 to top" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-010 rank 3" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-006 status: working" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-008 status: blocked -> can start" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-006 length: long" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-005 due 2026-12-18" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-005 due: none" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-006 waiting on: Dana in Legal" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-006 title: Plan capacity for Q1" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-006 partners: Product, Finance" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-011 add Noa" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-011 remove Noa" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-006 link: Budget sheet | \\share\budget.xlsx" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-004 note: Laptop is ordered." --by glm
```

What each one means: move above or below another mission; to top, to bottom, or rank N (position N); set the status (`can start`, `working`, `partly done`, `blocked`, `done`); set the length (`short`, `medium`, `long`); set or clear the due date (dates are `YYYY-MM-DD`); who it waits on; the title; partners; add or remove one person; add a link as `name | address`; add a line to the notes.

- `status: blocked -> can start` is refused unless the mission is blocked right now. Use it when the person says "it was blocked, now it can start".
- A note and a title are kept exactly as you write them. A note added with `note:` gets the day added in front (`2026-11-27: Laptop is ordered.`); do not type the date yourself.
- Use only people, dates and partners the person said. Never invent a deadline, a person, or a note. If a detail is missing, ask.
- To mark a mission done, the person must have said so: `"M-007 done"`.

## What the person says, and what you write

| They say | You write |
|---|---|
| "X needs to be higher", "make X more important" | `M-003 higher` (one place up) |
| "move X up two" | `M-003 up 2` |
| "X can wait", "lower X" | `M-003 lower` |
| "X is more urgent than Y" | `M-003 more important than M-001` (or `above`) |
| "X is less important than Y" | `M-003 less important than M-001` (or `below`) |
| "X is top priority", "X first" | `M-003 to top` |
| "X is third priority" | `M-003 rank 3` |
| "we started working on X", "X is in progress" | `M-003 status: working` |
| "X is stuck on Dana", "waiting for Legal on X" | `M-003 status: blocked` and `M-003 waiting on: Dana` |
| "X is half done", "park X" | `M-003 status: partly done` |
| "X is unblocked", "X can start now" | `M-003 status: can start` and `M-003 waiting on: none` |
| "X is finished" | `M-003 done` |
| "X is a big one", "X is quick" | `M-003 length: long` / `M-003 length: short` |
| "Noa is on X too" | `M-003 add Noa` |
| "X is due on the 20th" | `M-003 due 2026-12-20` (work out the full date; ask when the month is unclear) |
| "note on X that …" | `M-003 note: …` in their words |

"Higher" with no amount moves one place. After the move, read the order that `apply` prints and tell the person which missions are now above and below. If they say "more", move it again. If they say "much higher" or "near the top", run `list`, then ask above which mission it belongs.

```
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 higher" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 up 2" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 lower" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 down 1" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 more important than M-001" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 less important than M-001" --by glm
```

## Periods, links, mails and notes

Run `show` first: it prints the numbers of the periods and links (counted from 0), the file name of each mail, and the notes as they are.

```
node app/missions.mjs --data "DATA_FOLDER" show M-003
node app/missions.mjs --data "DATA_FOLDER" show M-003 --json
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 link remove: Mission folder" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 link remove: 0" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 period add: 2026-11-19..2026-11-21" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 period 0: 2026-11-10..2026-11-17" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 period remove: 1" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 mail: Section 4 draft | Dana | 2026-11-24 | The draft is on the share." --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 mail remove: 2026-11-24-section-4-draft.md" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 attach: MAIL_FILE" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 note edit: Finance owns question 31 => Finance and Legal share question 31" --by glm
```

What each one means:

- `link remove:` takes the link's name or its number.
- `period add: from..to` adds a work period; `period 0: from..to` changes period 0; `period remove: 1` removes period 1. Always give the end date. When work is going on now, set the status to `working` instead; that opens the period by itself.
- `mail: subject | sender | date | text` saves a mail the person dictates or pastes. Only the subject is needed; without a date it gets today's. Put the text on one line.
- `mail remove:` takes the mail's file name from `show`, or the name of its original.
- `attach:` saves a mail file the person gives you. `MAIL_FILE` stands for its full path, for example `C:\Users\<name>\Downloads\Reply.msg`. Only `.msg` and `.eml` files are taken.
- `note edit: old text => new text` changes the one place where the old text appears. Copy the old text exactly from `show`. Nothing after `=>` deletes it. If the old text appears twice, the change is refused: quote more of the line.
- To rewrite all the notes, the person must have asked for it: `notes replace: text` (see below).

## Several lines, one request

When lines belong to one request, put them in one `apply`. They are applied together or not at all, and one `undo` reverses them together.

```
node app/missions.mjs --data "DATA_FOLDER" apply "M-002 above M-001" "M-002 status: blocked" "M-002 waiting on: Dana in Legal" --by glm
```

## One sentence, several changes

The person says: "Dana sent section 4 of the audit, so we're working on it again and not waiting for anyone. Put it above the certificates and add Yael."

1. Find both missions: `find audit` gives M-003, `find certificates` gives M-001.
2. Read the notes with `show M-003` and copy the sentence that is no longer true.
3. Write one line per change and pass them all to one `apply`:

```
node app/missions.mjs --data "DATA_FOLDER" find audit
node app/missions.mjs --data "DATA_FOLDER" find certificates
node app/missions.mjs --data "DATA_FOLDER" show M-003
node app/missions.mjs --data "DATA_FOLDER" apply "M-003 status: working" "M-003 waiting on: none" "M-003 above M-001" "M-003 add Yael" "M-003 note edit: Section 4 is waiting on Dana. She said end of next week. => Section 4 arrived from Dana." --by glm
```

4. Report what the output says in one or two sentences: "The audit is being worked on, waits on nobody, is now just above the certificates, Yael is on it, and the notes say section 4 arrived."

## After a move

`apply` prints each change, then the order around a moved mission (`>` marks it). Read that list. Check that the mission is where the person asked. Then report in one sentence, for example: "M-013 is now first, above M-009."
Real output of the three-line example above (shortened):

```text
M-002 move above M-001
M-002 status: Being worked on → Blocked on someone
M-002 work paused 2026-11-25
M-002 waiting on: empty → Dana in Legal

Order around M-002:
  1  M-013  start    short  -          -           Clean up unused cloud accounts
> 2  M-002  blocked  long   Amir, Noa  2027-02-01  Move nightly reports to the new database
  3  M-001  start    short  Noa        2026-12-03  Renew the build server certificates
```

After a change that is not a move, report the printed line in one sentence.

## New missions and long notes

Create the mission first. The output says `created: M-016` (the number differs when other missions exist). Then add notes to that id in a second `apply`. Use one `note:` line per paragraph.

```
node app/missions.mjs --data "DATA_FOLDER" apply "new: Clean the wiki" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "new long: Rewrite the importer" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-016 note: Start with the Finance pages." "M-016 note: Ask Yael about the old export." "M-016 due 2027-01-10" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-016 notes replace: Start with the Finance pages, then the old export." --by glm
```

`notes replace:` throws away all the notes and keeps only the new text. Use it only when the person asked to rewrite the notes, and only after `show` so you know what goes away. To add more paragraphs after it, add `note:` lines in the same `apply`.

A new mission is last in importance. Move it only if the person asks.

## People

The team lives in person files. `people` lists everyone with today's state and the missions they are on, `person <name>` shows one person (absences, plans, the last 12 months of work with co-workers and workdays, every mission ever), `away` shows who is away today and in the next 14 days (`away --days 30` for longer) and warns when everyone on a mission is away. `show` also prints the names on each period (`who?` means unknown), blocked ranges and notes such as `Dana away, back Sun`.

```
node app/missions.mjs --data "DATA_FOLDER" people
node app/missions.mjs --data "DATA_FOLDER" person Noa
node app/missions.mjs --data "DATA_FOLDER" person Noa --json
node app/missions.mjs --data "DATA_FOLDER" away
node app/missions.mjs --data "DATA_FOLDER" away --days 30
node app/missions.mjs --data "DATA_FOLDER" find billing
```

The lines, each starting with the person's name (the name must already be on the team, or be added first):

```
node app/missions.mjs --data "DATA_FOLDER" apply "person new: Rina" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Noa away: 2026-12-20..2027-01-09 | reserve duty" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Noa away: 2026-11-27..2026-11-29" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Rina away: 2026-12-14.. | sick" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Noa away 0: 2026-12-01..2026-12-04" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Rina away remove: 0" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Amir next: M-010" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Yael next: M-010 | 2027-01-04" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Yael next remove: M-010" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Amir event: 2026-12-14..2026-12-16 | course" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-014 add reserve/Yossi" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-002 period 0 people: Amir, Noa" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-002 period 0 people: unknown" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Yael left: 2027-03-31" --by glm
```

What each one means: add a person; add an absence `from..to | kind` (both days are away; one day is just `2026-12-14`; no end, as in `2026-12-14..`, means the return date is unknown); change absence 0 or remove it (`person Noa` numbers them from 0); plan a mission for a person, with or without a start date; remove that plan; a dated event; add a person from outside the team; set who worked on period 0 of a mission (`unknown` clears the names); set the last day on the team.

Rules for absences and dates:

- Today's date is the one you know from your own context. If you do not have it, ask the person once. Never guess it.
- Write only the kind of an absence: `vacation`, `sick`, `reserve duty` or `course`. Never write a diagnosis, a family matter or any private detail, even when the person says it. If they give no kind, write no reason.
- Never invent a date or a name. If the person gives no end, ask, or write the open form `from..` when they say they do not know. If the name is not in `people`, ask whether to add them with `person new:`; do not pick the nearest name.
- "From the 20th" is the next 20th that has not passed (today counts). "Until Monday" means back on Monday, so the last away day is the day before. "For three weeks from the 20th" ends 21 days after the start, minus one: 20 Dec plus three weeks is `2026-12-20..2027-01-09`. "For N days" works the same way. The work week is Sunday to Thursday, but write calendar dates as said; do not skip weekends yourself.
- Plans are `next:` lines. "I want Amir on the billing split after New Year": run `find billing` to get the id, then write `Amir next: M-010`. "After New Year" is not a date, so write no date and say so: "Planned for Amir, with no start date." Add `| 2027-01-04` only when the person gives a day.
- People from outside the team are `reserve/<name>` (`M-014 add reserve/Yossi`). They have no record and are never away.
- When a mission is done, or the person is added to it, their plan for it goes by itself.

What the person says, and what you write. Dates assume today is Friday 2026-11-27:

| They say | You write |
|---|---|
| "Noa is out until Monday" | `Noa away: 2026-11-27..2026-11-29` |
| "Noa has reserve duty from the 20th for three weeks" | `Noa away: 2026-12-20..2027-01-09 \| reserve duty` |
| "Amir is sick, no idea when he is back" | `Amir away: 2026-11-27.. \| sick` |
| "I want Amir on the billing split after New Year" | `Amir next: M-010` |
| "Yael leaves on 31 March" | `Yael left: 2027-03-31` |

After an `apply`, read the printed line back to the person in one sentence. Then run `away` or `person <name>` when they ask who is free.

## Errors

An error prints one sentence and exits with code 1. Nothing was changed, not even the other lines of the same `apply`. Real output of the first refused example below: `There is no mission M-099.` Read the sentence, fix the line, run it again. If the mission or the wording is unclear, ask the person. These examples are refused on purpose:

```refused
node app/missions.mjs --data "DATA_FOLDER" apply "M-099 above M-001" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "M-006 status: flying" --by glm
node app/missions.mjs --data "DATA_FOLDER" apply "Dnaa away: 2026-12-01 | vacation" --by glm
```

"Nothing changed." with exit code 0 means the mission already had that value. Say so.

## Undo, log, check

`undo` reverses the last change group, whoever made it. Use it only to take back your own change when the person asks, or when you made a mistake. If it says a mission "was changed since", stop and tell the person. Never repair files by hand.

```
node app/missions.mjs --data "DATA_FOLDER" apply "M-007 done" --by glm
node app/missions.mjs --data "DATA_FOLDER" undo --by glm
node app/missions.mjs --data "DATA_FOLDER" log -n 3
node app/missions.mjs --data "DATA_FOLDER" check
node app/missions.mjs --data "DATA_FOLDER" backup
```

`log` shows recent changes, newest first. `check` prints `OK: no problems found.` or a list of problems; report them to the person and change nothing. `backup` copies the data folder once per day.
