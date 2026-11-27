---
doc: todo
audience: agent-primary
purpose: actionable task backlog — grep '^## ' for the index
---

# TODO

Order is priority: the top unblocked task is next. Done tasks live in TODO-ARCHIVE.md. The contract for all of them is [DESIGN.md](DESIGN.md).

## Fix mistakes by dragging on the timelines
On the team timeline, mission timeline and the person page lanes: drag a bar to shift its dates, drag either end to stretch or shorten it. Works for work periods, absences, dated `next:` plans and blocked ranges. On the team timeline, dropping a work bar on another person's row changes who worked it (the period's names: that person out, the other in). Each drop sends the existing changes (`period` set with dates or `people`, `person-entry` set, `blocked` set) through `/api/apply`, so it is logged and undoable; a refused drop snaps back and shows the error. Dates snap to whole days. Add the rules to DESIGN.md "Board" first.
Done when: browser checks stretch a work bar, move an absence, move a bar to another person, and see each change in the files; undo restores them.

## Show partners and who we wait on beside the status
`partners:` and `waiting:` exist but show only as text boxes on the mission page. Cards and the mission page's status line show them after the status: `Blocked on someone · waiting on Dana in Legal · with Legal, Finance`. Partners stay free text. Empty parts are left out.
Done when: a browser check sees partners and waiting on a card and on the mission page.

## Date every added note
Every note added through `note` (board, agent, change line) and `person-note` starts with the day it was added: `2026-11-27: talk to Dana first`. Replacing or editing the whole notes adds no date. Update DESIGN.md's `note` row and the log line first.
Done when: unit tests show the date on a mission note and a person note added on a fixed "today"; the guide test passes.

## Add an AI summary to each mission (blocked: user — how a program reaches GLM on the work machine)
A "Summarise" button on the mission page sends the mission (fields, notes, mails, periods, partners) to GLM and shows its answer: where it stands, what to do next and when, and what could be done earlier. The summary is saved with its date (in the mission folder, logged and undoable) and marked stale when the mission changed since. This breaks the "no network calls" rule, so DESIGN.md needs an exception first: only to the one configured GLM address, off unless set, and never sending people data (absences, person notes). Needed from the user, found on the work machine: the address and format (for example an OpenAI-style `/v1/chat/completions`), or a command, and where the key is kept.
Done when: on the sample with a stand-in GLM, Summarise saves and shows a summary, a later change marks it stale, and with GLM unreachable the button says why and nothing else breaks.

## Give the sample a year of invented history
The sample's work all sits in October to December, so the timelines show a sparse right edge and the year zoom looks empty; idle gaps, parallel sub-lanes, a person who left and a stretch with an unknown name are hardly exercised. Add invented older periods, a leaver and a second blocked range, then update the tests and screenshots that count them.
Done when: both timelines on the sample look like mockups A and B in a year zoom, a leaver row is dimmed, and all tests and browser checks pass.

## Decide what the timelines still lack
After the first real use, decide what is missing: a filter by person, a "who is free in December" shading, or nothing. Hover is an SVG title (a short delay, no touch); a small tooltip is the upgrade if it is too slow.
Done when: the user has used both timelines on real data, and either named what to add or said it is enough.

## First run on the work machine (blocked: user)
Nothing has run on Windows yet. Node.js 18 or newer is installed there (user, 2026-11-27). Carry the repository in, double-click `start.cmd`, and tell me what happens. Things to try, in order: `start.cmd` asks for a password (nothing shows while you type) and the board then asks for it in the browser, and Lock works; the board opens with an empty data folder; create a mission and drag it; point the agent there at `AGENT-GUIDE.md` and dictate one change; drag a mail straight out of Outlook onto the board (whether Outlook hands the browser a file is the one thing that could not be tested); drag a saved `.msg` from Explorer as the fallback; press "Open" on a link to a file on a share and on a mail original (opening goes through `explorer.exe`, untested).
Done when: each of those seven has a yes or a described failure.

## Bring the existing OneNote missions in (blocked: run on the work machine)
Done on the work machine, since the data cannot leave it: the agent there reads the pasted OneNote page and creates missions through the command line. Once people exist, it creates the team first (`person new:`). The page has no who-and-when, only some past status: where it gives dates, write work periods with unknown names and `blocked:` ranges; invent nothing.
Done when: every mission from the OneNote page is on the board.

## Decide whether a person can be erased from the log (blocked: user — decide later)
`changes.jsonl` and the backups keep every old version of a person file. Erasing one person from them breaks undo for those entries. Asked 2026-11-27; the user chose to decide later. Until then, absences hold only a kind.
Done when: the user has answered and the answer is in DESIGN.md "Protection".

## Design the private-network version with LDAP login (blocked: after the trial on the work machine)
The user wants a version on the private network with LDAP login and admin and user rights. Decided so far: a user sees and updates missions but no people data (absences, plans, goals, person notes are admin only). It breaks today's rules (127.0.0.1 only, one person's private board, the CLI as the agent's way in), so it needs its own design session first.
Done when: a design is approved and its rules are in DESIGN.md.
