---
doc: todo
audience: agent-primary
purpose: actionable task backlog — grep '^## ' for the index
---

# TODO

Order is priority: the top unblocked task is next. Done tasks live in TODO-ARCHIVE.md. The contract for all of them is [DESIGN.md](DESIGN.md).

## Send the board's text box to GLM (blocked: user — still wanted?)
Asked 2026-11-25. Answered 2026-11-26: GLM runs in a full agent front-end (T3 or a terminal) and changes missions through the command line, so plain speech already works there (see AGENT-GUIDE.md). Open question: is the board's own text box still worth sending to GLM, for example by running the agent's command line non-interactively, or is talking to GLM in T3 enough? Today "Change by text" only understands fixed phrasings; "M-009 is third priority" was refused. The text should go to GLM as a prompt, together with the current mission list, and GLM answers with change lines that the server checks and applies like any other change (logged as `glm`, undoable). It must work by title, with no mission number typed. Needed from the user: the way to call GLM from a program there — an HTTP address (and its format) or a command to run.
Done when: typing "M-009 is third priority" and "make the audit more urgent than the certificates and note that Dana is out till Monday" on the board applies the right changes and shows the lines GLM produced; a prompt GLM cannot turn into valid lines changes nothing and says why; with GLM unreachable the box still accepts plain change lines.

## Stop the board's "add period" from opening a period on a mission that is not being worked on
Found 2026-11-26. The mission page's add-period button (`app/public/board.js`, `data-add-period`) sends an open period from today whatever the status, and `check` then reports "it has an open work period but is not being worked on". Either give the new period an end (today) unless the status is `working`, or offer "start working" instead.
Done when: adding a period on a blocked mission from the board leaves `check` at OK, and the UI check covers it.

## Understand plain position phrases without GLM
"M-009 is third priority" should work even when GLM is unreachable. Already done: `higher`, `lower`, `up 2`, `more important than M-001`. Still to accept `priority 3`, `is third priority`, `3rd`, `#3`, `second most important`, and ordinal words up to twentieth. Shorten the "Not understood" message to three examples; the current one is too long to read.
Done when: parse tests cover those phrasings and the message fits on two lines of the board.

## Make the browser checks steady on a busy machine
Found 2026-11-26. `node app/test/ui-check.mjs` failed about one run in five while other programs loaded the machine, each time on a different check (16 timed out waiting for a new title on a card; 17 counted extra refused requests). Check 6 had a real race, now fixed; the others look like waits that are too short.
Done when: twenty runs in a row pass with the machine under load.

## First run on the work machine (blocked: user)
Nothing has run on Windows yet. Carry the repository in, double-click `start.cmd`, and tell me what happens. Things to try, in order: the board opens with an empty data folder; create a mission and drag it; point the agent there at `AGENT-GUIDE.md` and dictate one change; drag a mail straight out of Outlook onto the board (whether Outlook hands the browser a file is the one thing that could not be tested); drag a saved `.msg` from Explorer as the fallback; press "Open" on a link to a file on a share and on a mail original (opening goes through `explorer.exe`, untested).
Done when: each of those six has a yes or a described failure.

## Decide how the data folder is protected (blocked: user)
Today's OneNote page is password locked. Plain files rely on the Windows login and disk encryption. Open question to the user: is that enough, or is a password inside the app needed?
Done when: the user has answered and the answer is in DESIGN.md.

## Bring the existing OneNote missions in (blocked: run on the work machine)
Done on the work machine, since the data cannot leave it: the agent there reads the pasted OneNote page and creates missions through the command line.
Done when: every mission from the OneNote page is on the board.
