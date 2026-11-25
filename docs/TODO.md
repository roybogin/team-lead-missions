---
doc: todo
audience: agent-primary
purpose: actionable task backlog — grep '^## ' for the index
---

# TODO

Order is priority: the top unblocked task is next. Done tasks live in TODO-ARCHIVE.md. The contract for all of them is [DESIGN.md](DESIGN.md).

## Build the file store and the change engine
`app/lib/format.mjs`, `changes.mjs`, `store.mjs`, plus `sample-data/` converted from the 15 invented missions in `prototype/board.html`. Everything else builds on this, and it is where data could be lost.
Done when: `node --test app/test/` passes, covering every change type, every change-line example in DESIGN.md, refusal of invalid changes without writing, round-trip of unknown header keys and CRLF files, and undo.

## Build the command line (blocked: file store)
`app/missions.mjs` as specified in DESIGN.md. This is how the agent on the work machine changes missions.
Done when: tests run every sub-command against a temporary copy of the sample and check output, exit codes and the files on disk.

## Build the local server (blocked: file store)
`app/server.mjs` as specified in DESIGN.md: state, apply, undo, events, static files, mail files, host and origin checks.
Done when: tests start the server on a temporary copy and exercise every route, including a refused change, a path-traversal attempt, a wrong Host header, and an event arriving after a file is edited on disk.

## Port the board to the server (blocked: local server)
Move `prototype/board.html` into `app/public/` and replace browser storage with the API. Add the "New mission" button and live refresh.
Done when: a headless-Chrome script drives drag between squares, reorder in "By importance", the done bar, a text change, opening a mission page, editing notes, adding a person and a link, undo, and creating a mission, and each one is visible in the files on disk.

## Drag a mail from Outlook into the mission board (blocked: board port)
Asked 2026-11-25. Dropped on a mission, the mail attaches to it (subject, sender, date, text, saved file). Dropped on the board, it creates a new "Can start" mission from the mail. Unknown until tested on the work machine: whether Outlook there hands the browser a `.msg` file on drop.
Done when: `.eml` and `.msg` files dropped on the page land in the mission's `mails/` folder with subject, sender, date and text read out of them, checked by tests with sample files; and I have tried a real drag from the work Outlook.

## Make it easy to run on the work machine (blocked: board port)
A `start.cmd` that starts the server and opens the browser, a short README on carrying the folder in and choosing the data folder, daily backup of the data folder on server start (keep 14), and a guide file telling the agent there how to make changes through the command line.
Done when: a fresh copy of the repository starts with one double-click on Windows and the guide's examples all run.

## Decide how the data folder is protected (blocked: user)
Today's OneNote page is password locked. Plain files rely on the Windows login and disk encryption. Open question to the user: is that enough, or is a password inside the app needed?
Done when: the user has answered and the answer is in DESIGN.md.

## Bring the existing OneNote missions in (blocked: run on the work machine)
Done on the work machine, since the data cannot leave it: the agent there reads the pasted OneNote page and creates missions through the command line.
Done when: every mission from the OneNote page is on the board.
