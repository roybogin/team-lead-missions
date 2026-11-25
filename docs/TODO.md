---
doc: todo
audience: agent-primary
purpose: actionable task backlog — grep '^## ' for the index
---

# TODO

Order is priority: the top unblocked task is next. Done tasks live in TODO-ARCHIVE.md. The contract for all of them is [DESIGN.md](DESIGN.md).

## First run on the work machine (blocked: user)
Nothing has run on Windows yet. Carry the repository in, double-click `start.cmd`, and tell me what happens. Things to try, in order: the board opens with an empty data folder; create a mission and drag it; point the agent there at `AGENT-GUIDE.md` and dictate one change; drag a mail straight out of Outlook onto the board (whether Outlook hands the browser a file is the one thing that could not be tested); drag a saved `.msg` from Explorer as the fallback; press "Open" on a link to a file on a share and on a mail original (opening goes through `explorer.exe`, untested).
Done when: each of those six has a yes or a described failure.

## Guard against two edits of the same notes
If an agent changes a mission's notes while I have its notes editor open, saving overwrites the agent's text. Send the notes text the editor started from as `expect`, and on a mismatch show both versions instead of saving.
Done when: a browser check edits notes from the command line while the editor is open and the save is refused with both texts shown.

## Decide how the data folder is protected (blocked: user)
Today's OneNote page is password locked. Plain files rely on the Windows login and disk encryption. Open question to the user: is that enough, or is a password inside the app needed?
Done when: the user has answered and the answer is in DESIGN.md.

## Bring the existing OneNote missions in (blocked: run on the work machine)
Done on the work machine, since the data cannot leave it: the agent there reads the pasted OneNote page and creates missions through the command line.
Done when: every mission from the OneNote page is on the board.
