---
doc: design
status: approved (trial)
date: 2026-11-27
purpose: people on the mission board — person files, absences, plans, named work periods, the team and mission timelines
---

# People on the mission board — design

This document adds people to the board. Once it is approved, its contract parts (file formats, changes, change lines, command line, server, board) are folded into [DESIGN.md](../../DESIGN.md) before any behaviour changes. DESIGN.md stays the contract; this file records the reasoning.

## Why

The team lead plans who does what next. To do that they need to see, in one picture, who worked on what over the last year, who is away and when, and what is already planned for each person. Today the board knows only the names on each mission (`people:`) and the dates of work (`periods:`), with no link between the two. It knows nothing about absences, growth or future plans.

The year of history is mainly for the graph: looking at it should make it obvious what needs doing next.

"People" means the lead's own team, including the lead ("me"). People outside the team who do work on a mission are recorded through one shared person, `reserve`, together with their name (see Reserve). Partners and "Dana in Legal" in `waiting:` stay free text.

## Goals

- A person has a profile (name and notes; no role or skills), absences (dated, with a reason), plans (missions meant for them next, growth goals, dated events such as a course or a contract end), and a mission history.
- History: the last year in detail (every stretch of work, with dates and co-workers) and all earlier work as a plain list.
- Each mission shows its own cycle: when it was worked on, when it sat idle or blocked, and who worked in each stretch.
- The board uses absences: "Dana away, back Sun" on her missions, and a warning when everyone on an open mission is away.
- Two new graph views: the **team timeline** (one row per person, mockup A) and the **mission timeline** (one row per mission, mockup B). A **person page** opens from any name (mockup C). The mission page shows its own row of the mission timeline.
- Everything follows the existing rules: plain files, every change named, logged and undoable, the same change lines for the board and the agent.

## Non-goals

- No records on people outside the team beyond their name on the missions they worked on. Absence warnings do not read the `waiting:` text.
- No role or skills on a person (the lead's decision). Hand-written keys are still kept, as for any unknown key.
- No time tracking. Periods say who worked on a mission and on which days, not how many hours.
- No rebuilding of older history from `changes.jsonl`. On the work machine the log is still empty: the board has not run there yet, and the OneNote import has not happened. Older history comes in through the OneNote import. The OneNote page doesn't record who worked when, only some past status. So the import writes periods (with unknown names) and `blocked:` ranges only where the page gives dates, and invents nothing. The year graph starts mostly empty and fills with use. The lead can fill in a "who?" period by dictating `M-003 period 0 people: Dana` whenever they remember.
- No load grid (mockup D). The team timeline covers it.
- No performance ratings or scores of any kind.

## Anti-goals (would make it a failure even if it works)

- The board becomes a surveillance log. Absence reasons are a kind ("vacation", "sick", "reserve duty"), never medical or private detail. The agent guide says so, and the board's placeholder shows only kinds.
- History that silently lies. A period whose names are unknown is shown as unknown, never filled in with a guess.
- Keeping it up takes work. Normal use (status changes, adding and removing people) records who worked when without any extra step.

## Constraints

Everything in DESIGN.md applies: Node 18+, no packages, no network, 127.0.0.1 only, atomic writes, one log entry per change group, undo, `sample-data/` holds only invented people, and real data never enters the repository.

People are personal data. That raises the stakes on the open task "Decide how the data folder is protected" (see [Privacy](#privacy)).

## Approaches considered

Where a person's own data lives (their history always comes from the mission periods and is never stored twice):

1. **One folder per person, `people/<folder>/person.md` (chosen).** Same header-plus-notes format as `mission.md`. Repeated `away:`, `next:`, `goal:` and `event:` lines work like `link:`. A change touches only that person's file. It reuses the parser, the change engine and undo almost unchanged, so the agent learns nothing new.
2. **One `team.md` with a section per person.** The whole team fits in one file. But every edit rewrites a shared file, everyone's notes pile up in one place, and it needs a second file layout.
3. **Person folders plus one shared `calendar.txt` for absences and events.** A team calendar is a single file read. But one person's data is split over two places, and the agent has to know which one to edit.

Graph views considered (mockups in [2026-11-27-people-mockups.html](2026-11-27-people-mockups.html), invented data): A team timeline, B mission timeline, C person page, D people × weeks load grid. Chosen: **A as the main graph, B as a separate view, C as the page behind every name.** D is dropped because it is A in less space, without the missions.

How the history is stored was decided by the lead before this design: **names on each mission work period**, split whenever someone joins or leaves, recording who actually worked. Time when a mission is blocked belongs to nobody. This was chosen because it is the easiest to query.

## Data folder

```
people/
  dana/
    person.md
  me/
    person.md
missions/…
order.txt
changes.jsonl
```

### person.md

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
created: 2026-11-27
---
Free notes in Markdown, kept byte for byte like mission notes.
```

- Same header rules as `mission.md`: `key: value`, single-line values, unknown keys kept in place, line endings kept, the notes after the second `---`.
- `name` is required and unique within the team, ignoring case. It may not contain `,`, `(`, `)`, `|`, `:`, `/`, `+` or `&`, the word "and" on its own, or a person keyword as a word, and may not look like a mission id. `me` is a normal person named `me`; the lead creates it like anyone else. `reserve` is reserved for the shared outsider person (see Reserve).
- `away: <from>..<to> | <reason>`: whole days, both ends included. An open end (`2026-11-27.. | sick`) means the return date is unknown. A single day may be written `2026-11-27 | sick`. The reason is free text, and the guide asks for a kind only.
- `next: <mission id>[ | <planned start>]`: a mission the lead means to give this person. The date is optional.
- `goal: <text>[ | <by date>]`.
- `event: <from>[..<to>] | <text>`: a dated event such as a course or the end of a contract.
- `left: <date>`: the person has left the team (see Leaving). Empty or missing for current members.
- The folder name is made from the name when the person is created (lowercase, spaces to `-`, the same `slug` rule as mails, with a `-2` suffix on a clash) and never changes, even when the person is renamed. The `name` header is the truth, and the folder is only a place.

### Named work periods in mission.md

```
periods: 2026-11-10..2026-11-11 (Dana), 2026-11-12..2026-11-15 (Dana, Noa), 2026-11-25.. (Dana)
blocked: 2026-11-16..2026-11-24
```

- Each period may carry the names of the people who worked in it, in parentheses. Periods are now split at commas outside parentheses; `parsePeriods` and `formatPeriods` change accordingly.
- A period with no parentheses has **unknown** names. This is what all existing data looks like, and it stays valid. The board shows it as "who?" and lets you fill it in. It is never guessed.
- `()` says explicitly that nobody worked. The rules never write it: a period opened while `people:` is empty gets unknown names, because that is not known either.
- **New field `blocked:`** holds date ranges in the period format, without names. The status rules keep it up to date, so the mission timeline can draw blocked time differently from idle time. A gap covered by neither `periods` nor `blocked` is idle. (My call: the change log has status history too, but reading it for every graph means parsing every past file text. One more field in the same format is cheaper and can be edited by hand.)
- Names a change introduces (adding a person to `people:`, setting a period's names) must belong to a person file. Names already in a file are carried along untouched by splits and status changes, so a hand-written name never blocks an unrelated change. `check` lists them as warnings. `people:` stays as it is: who is assigned now.

## Rules that keep history without extra steps

These extend the existing status rules in DESIGN.md:

- Entering `working` opens a period from today carrying the current `people` names, or unknown names when `people:` is empty. A `new` mission created as `working` or `blocked` follows the same rules (today `new` builds its own period and skips the status rules).
- Adding or removing a person on a mission with an open period splits it: the open period ends yesterday and a new one opens today with the new names. If the open period started today or later, its names change in place, so no empty or backwards periods appear.
- Leaving `working` closes the open period today (unchanged).
- Entering `blocked` opens a `blocked` range from today. Leaving `blocked` closes it today. An open `blocked` range is refused on a mission that is not `blocked`, as open periods are. `check` reports `status: blocked` with no open range and the reverse (from hand edits or imports). Undo restores both fields, as for any change.
- Adding a person who has a `next:` line for that mission removes that line in the same change group. The plan has come true, and the log line says so (`Dana next-: M-012 (now on it)`). Marking a mission done removes every `next:` line for it in the same way (`Dana next-: M-012 (done)`).
- Absences never split periods. "Who actually worked" on a given day is the period's names minus anyone away that day, computed when the board reads the files. That keeps the files short, and a late-entered absence fixes history by itself.

## Leaving the team

`Dana left: 2027-01-31` sets `left:` (the last day on the team). After that date the person drops out of the team timeline rows and out of the "Add a person" suggestions. Their name stays in every period, and their person page still opens. Person files are never deleted by a change, because history refers to them.

- The check applies only to names a person or agent writes. A departed person can't be added to a mission's `people:`, and can't be typed into a period that runs past their `left` date. They can be named on periods that ended by then, so "who?" periods can still be filled in and old history imported in any order. Periods that splits and status changes produce keep their names, so removing Dana from a mission after she left, or setting `left` late, is never refused.
- `left` may be a future date, and nothing runs on a schedule. Days after `left` count like an absence when the files are read, so an open period that still carries the name doesn't claim work that didn't happen. While the person is still on an open mission, the card and `check` (as a warning) say `Dana leaves on 31 Jan and is still on M-003`, so the lead reassigns the work. Days after `left` don't feed the "everyone away" warning, since this message already covers them.

## Reserve: people from outside the team

One special person, `reserve`, stands for anyone from outside the team who works on a mission. It is always written together with the real person's name: `reserve/Yossi`.

```
people: me, reserve/Yossi
periods: 2026-11-12..2026-11-15 (Noa, reserve/Yossi)
```

- `people/reserve/person.md` is created in the same change group the first time `reserve/<name>` is written. It has a name and notes, and no absences, plans or `left`. Changes that would add those to it are refused.
- After `reserve/`, the name is free text. It is not checked against person files, so outsiders need no records of their own. It may not contain the characters a person's name may not contain. `reserve` on its own, without a name, is refused.
- Matching ignores case, and `/` is forbidden in team members' names, so `reserve/Yossi` can never be mistaken for a member.
- The reserve person page lists every mission outside people worked on, with each name and stretch. Below it is the list of names seen, each with their missions.
- On the team timeline, reserve is one row after the team, with each bar labelled with the mission and the name (`M-003 · Yossi`).
- On cards, the mission page and the mission timeline, the name shows as `Yossi (reserve)`. Clicking it opens the reserve page.
- Reserve people are never away as far as the board knows. A mission with one or more of them is never "everyone away".
- Change lines: `M-003 add reserve/Yossi`, `M-003 remove reserve/Yossi`, `M-003 period 0 people: Noa, reserve/Yossi`.

## Days and the work week

- The work week is **Sunday to Thursday** (confirmed by the lead). Friday and Saturday are not workdays: they don't count in "days worked", and "back on" skips them. The work week is a constant in one place in `format.mjs`, so changing it later means editing one line.
- "Back Sun" names the first workday after the absence, written as a short weekday when it is within the next 7 days and as a date (`until 4 Jan`) otherwise. An open-ended absence shows as "away, back unknown". An open-ended absence that started more than 5 workdays ago is flagged on the person page and as a `check` warning, because a forgotten one silently removes that person's later work from every view.

## What the board shows

### On mission cards and the mission page

- A person on the mission who is away today: `Dana away, back Sun`.
- A person whose absence starts within the next 7 days: `Dana away from Tue`.
- **Everyone away:** a mission with two or more people, all away on the same workday within the next 14 days, shows `Everyone on it is away 28–31 Dec` in the warning style. It applies to `working` missions, and to other open missions whose `due` falls inside those 14 days. A one-person mission needs no extra warning: the person's own absence note already says it. Days off for a course are recorded as `away` (reason `course`), so they count; `event:` is for markers such as a contract end and doesn't count.
- On the mission page, each name is a link to the person page. Under "Periods", each period shows its names, and those with unknown names show "who?" with an inline editor.
- The mission page shows its own row of the mission timeline (the same drawing as view B) over the whole life of the mission: work stretches with thickness and names, idle gaps with their length in days, blocked stretches, and planned starts from people's `next:` lines.
- "Planned for Dana (from 4 Jan)" appears on a mission named in someone's `next:`.

### Team timeline (new layout, mockup A)

- Chosen from the layout switch, next to by status, by length and by importance.
- Spans the last 12 months plus the next 8 weeks. It opens scrolled so today is in view, with buttons to show 3 months or the whole year.
- One row per current team member (`me` first, then by name), plus anyone who has left but worked in the shown range (dimmed). Missions running in parallel stack as sub-lanes in the row.
- In each row: work stretches as bars in the mission's colour, labelled with the mission id; absences hatched; events as dashed boxes with ★; `next:` plans with a date as dashed bars lasting the mission's length (short 2 weeks, medium 4, long 8), ending at the mission's `due` if that comes first. A plan whose date has passed without the person being added is marked overdue. A `next:` without a date shows as a chip after the name.
- Days in a stretch on which the person was away are drawn hatched over the bar, so "who actually worked" is visible.
- Hovering shows the details (mission, dates, co-workers). Clicking a bar opens the mission, and clicking a name opens the person page.
- A today line, with the future shaded.

### Mission timeline (new layout, mockup B)

- One row per mission that is open or had work in the shown range. Open missions come in importance order, then done ones by their last day of work.
- Bar thickness is the number of people who actually worked in the stretch (period names minus absences, from `history.mjs`, the same numbers as the team timeline), and the names are written on the bar when it fits. Unknown-name periods are grey and labelled "who?". Idle gaps are dotted with their length in days, blocked ranges dashed in the blocked colour, and planned starts dashed.
- The "everyone away" warnings for the next 14 days are listed above the rows.
- The same range and zoom as the team timeline.

### Person page (mockup C)

Opens from any name on the board, or from the URL (`#person=Dana`, like the open mission).

1. Profile: name and today's state (away until…, or the missions they are working on now). The editable fields work the same way as on the mission page.
2. Plans: `next:` missions with their dates, goals with their due dates, and events.
3. The last 12 months as lanes: missions, absences, plans. This is the same drawing as one row of the team timeline, split into those three lanes.
4. Recent history in detail: one line per mission worked in the last 12 months, with id, title, current status, each stretch (dates and co-workers), and workdays worked (absences and weekends removed).
5. Full history: every mission they ever worked on, newest first, as `id · title · month–month`.
6. Notes, with the same editor and the same two-edits guard as mission notes.

A small **Team** list (a button beside "New mission") shows every person with today's state, gives access to anyone with no work yet, and has an "Add a person" field.

All drawing is inline SVG built in the board's own script, with no library. The board's colours and dark mode apply.

## Changes

New change objects, all checked, applied and logged like the existing ones. A person is named by `name`, matched ignoring case.

| Change | Fields | Effect |
|---|---|---|
| `person-new` | `name` | Create `people/<folder>/person.md`. Refused if the name exists or is not allowed. |
| `person-set` | `name`, `field` (`left`), `value`, optional `expect` | Set a field; an empty value clears it. |
| `person-rename` | `name`, `to` | Change the `name` header, and the name in every mission's `people:` and `periods:`, in one change group. |
| `person-entry` | `name`, `kind` (`away`, `next`, `goal`, `event`), and `add` (fields), `set` (`{index, …}`) or `remove` (an index, or for `next` the mission id) | Edit repeated lines. Dates are checked; `next` must name an existing open mission. |
| `person-note` / `person-notes` | as `note` / `notes`, with `name` instead of `id` | Append to, replace, or edit one place in the person's notes, with the same `expect` guard. |
| `period` (extended) | `add` and `set` accept `people` (an array of names, or `null` for unknown) | Set the names on a period. The existing rules apply. |
| `blocked` | `id`, `add` `{from,to}`, `set` `{index,from,to}` or `remove` `index` | Edit blocked ranges, like `period`. |

Validation additions:
- Names in `person` (mission) and in period `people` must belong to a person file who has not left. The refusal is "There is no person Dnaa on the team; add them with `person new: Dnaa`."
- An `away` range must end on or after its start.
- An absence overlapping another one of the same person is allowed, and `check` reports it.

### Change lines

A person line is recognised by its shape, without knowing the team: one or more words, then a person keyword (`away`, `next`, `goal`, `event`, `note`, `note edit`, `notes replace`, `left`, `rename`), an optional index or `add`/`remove`, then `:`. Lines starting `person new:` create a person. The name is looked up when the group is applied, as mission ids are, so `"person new: Rina" "Rina away: …"` works in one `apply` (the command line parses with no state, and the server with the state from before the change). Person lines are recognised before mission lines, so `Dana note: ask about M-003` is a note on Dana. DESIGN.md's rule "the first mission id in the line is the subject" is rewritten to say this. `M-003 blocked add: …` and `M-003 blocked remove: …` are matched before the status words, since `M-003 blocked` alone sets the status.

```
person new: Dana
Dana away: 2026-12-20..2027-01-03 | vacation
Dana away: 2026-11-27 | sick           Dana away: 2026-11-27.. | sick
Dana away 0: 2026-12-20..2026-12-24    Dana away remove: 0
Dana next: M-012                       Dana next: M-012 | 2027-01-04      Dana next remove: M-012
Dana goal: Run a design review | 2027-03-31                                Dana goal remove: 0
Dana event: 2026-12-14..2026-12-16 | Kubernetes course                     Dana event remove: 0
Dana note: prefers mornings for deep work
Dana note edit: mornings => afternoons
Dana notes replace: …
Dana left: 2027-01-31                  Dana left: none
Dana rename: Dana Levi
M-003 period 0 people: Dana, me        M-003 period 0 people: unknown
M-003 period add: 2026-11-10..2026-11-11 (Dana)
M-003 blocked add: 2026-11-16..2026-11-24   M-003 blocked remove: 0
```

Dates are `YYYY-MM-DD`, as everywhere. Turning "out until Monday" into dates is the agent's job, and the guide shows how. Log lines follow the existing canonical form: `Dana away+: 2026-12-20..2027-01-03 (vacation)`, `M-003 work period 2026-11-12.. split: Dana + Noa`, `Dana next-: M-012 (now on it)`.

## Library

- `format.mjs`: person parse and serialise (`personFromDoc`, `newPersonText`, `personProblems`), period parsing with names, `blocked`, the work week, and the day maths (`isAway(person, date)`, `backOn(person, date)`, `workdays(from, to, person)`).
- `store.mjs`: `loadSnapshot` also reads `people/*/person.md`. The write whitelist (`REL_OK`) adds `people/<folder>/person.md`. `readState` adds `people: [{name, folder, away[{from,to,reason}], next[{id,from}], goals[{text,by}], events[{from,to,text}], left, created, notes}]`. `checkData` returns `{ok, problems, warnings}`. Problems are things no change can write: duplicate names, a broken person header, `blocked` status and range out of step. Warnings are states that normal use produces and the lead may want to act on: names without a person file, a departed person still on a mission, overlapping absences, an open absence older than 5 workdays. `ok` depends on problems only. The command line prints warnings after problems and still exits 0. Undo of `person-new` removes the then-empty person folder, as undo of `new` does for missions, and name clashes are checked against `person.md` files, not folders. `REL_OK` and undo's file labels cover person files.
- A new `app/lib/history.mjs` (pure, no file access) works out everything the views and the command line need from `readState`: per-person stretches with co-workers and absence days, idle and blocked gaps per mission, the absence notes and "everyone away" warnings for a date, and the recent and full history lists. Both the board (served as a static module) and the command line use it, so they cannot disagree.

## Command line

```
node app/missions.mjs [--data <dir>] people                 one line per person: name, today's state, missions now
node app/missions.mjs [--data <dir>] person <name> [--json] profile, absences, plans, recent history in detail, full list
node app/missions.mjs [--data <dir>] away [--days <n>]      who is away today and in the next n days (default 14), plus the "everyone away" warnings
```

`apply` takes the new change lines. `show <id>` prints period names, blocked ranges and absence notes. The mission page's history also lists person lines that name the mission (`Dana next: M-012`). AGENT-GUIDE.md gets a People section: how to turn "Dana is out until Monday", "Noa has reserve duty from the 20th for three weeks" and "I want Amir on the billing split after New Year" into lines, the rule to write only the kind of an absence, and the rule never to invent dates. The guide test runs every new command.

## Server

`GET /api/state` also returns `people`. `history.mjs` is served under `/lib/history.mjs` for the board. No other routes: every person change goes through `POST /api/apply`. The file watcher already covers the whole data folder.

## Privacy

- People data shares the risks of the data folder. The decision in "Decide how the data folder is protected" now covers health-adjacent data (sick days) and HR data (contract ends), so it should be made before real people are entered.
- `changes.jsonl` keeps the full before and after text of every file it touched, forever, and the daily backups copy it. Deleting an absence from a person file does not delete it from the log. A way to scrub one person from the log (which would break undo for those entries) is not part of this design; it goes to the protection decision.
- The agent guide tells the agent to record only absence kinds and dates, never reasons beyond the kind.

## Sample data and tests

- `sample-data/people/` gets invented people for every name in the sample (`me`, Amir, Noa, Yael; Dana stays a partner in Legal, so the sample also shows that a name in `waiting:` is not a person), with a few absences, plans and events. Sample periods get names, at least one period keeps unknown names, and at least one mission has a `blocked:` range.
- Unit tests: parsing periods with names (commas inside parentheses, unknown, `()`), splitting on add and remove (including the same-day case), status-driven `blocked` ranges, `next:` removed on assignment, rename across missions, absence maths across a weekend, "everyone away", refusing unknown and departed names, undo of each.
- Browser checks: the team timeline renders and opens a mission on click; the person page opens from a name; a card shows "away, back"; editing "who?" on a period writes the names.

## Left to the builder

- Exact SVG layout, colours per mission (stable per id), sizes, tooltips and zoom behaviour. The mockups file shows the intended structure and density.
- The internal shape of `history.mjs` results.
- Error sentences, following the existing tone.
- Whether `person` (mission) and `person-*` share code.

## Calls I made (for the lead to check)

1. No backfill of history from `changes.jsonl`. The OneNote import brings dated status only, so past periods start as "who?".
2. Absences don't split periods. Who actually worked is computed, and a forgotten open-ended absence is flagged.
3. A new `blocked:` field instead of reading status history from the log, kept in step with the status by the rules and `check`.
4. Names a change introduces must belong to a team member. Names already in files are carried along, and `check` warns about them.
5. The person folder is named once, at creation. Renaming changes only the `name` header.
6. Sunday–Thursday work week (confirmed by the lead).
7. "Everyone away": two or more people, all away on the same workday in the next 14 days, on `working` missions or missions due in that window. Course days off are recorded as `away`.
8. Undated `next:` plans appear as chips. Dated ones appear as bars as long as the mission's length, or up to its due date, and are marked overdue once their date passes.
9. `next:` is removed automatically when that person is added to the mission, or when the mission is done.
10. Leaving: days after `left` count as away. The `left` check applies only to names someone writes, never to periods the rules split.
11. `check` separates problems (never written) from warnings (normal states to act on).
12. Reserve is written `reserve/<name>`. It has one row on the team timeline and is never counted as away.
