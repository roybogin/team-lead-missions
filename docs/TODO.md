---
doc: todo
audience: agent-primary
purpose: actionable task backlog — grep '^## ' for the index
---

# TODO

Order is priority: the top unblocked task is next. Done tasks live in TODO-ARCHIVE.md. The contract for all of them is [DESIGN.md](DESIGN.md).

## Drag a mail from Outlook into the mission board
Asked 2026-11-25. Dropped on a mission, the mail attaches to it (subject, sender, date, text, saved file). Dropped on the board, it creates a new "Can start" mission from the mail. Unknown until tested on the work machine: whether Outlook there hands the browser a `.msg` file on drop.
Done when: `.eml` and `.msg` files dropped on the page land in the mission's `mails/` folder with subject, sender, date and text read out of them, checked by tests with sample files; and I have tried a real drag from the work Outlook.

## Make it easy to run on the work machine
A `start.cmd` that starts the server and opens the browser, a short README on carrying the folder in and choosing the data folder, daily backup of the data folder on server start (keep 14), and a guide file telling the agent there how to make changes through the command line.
Done when: a fresh copy of the repository starts with one double-click on Windows and the guide's examples all run.

## Open file links and mail originals from the board
A page served over http cannot open `\\share\…` paths or hand a `.msg` to Outlook, so today the board only offers "Copy path". Add a server route that opens a path with the system's default program, allowed only for paths that appear in a mission's links, notes or mails folder.
Done when: clicking a file link or a mail original on the board opens it on Windows, and a path that is not in any mission is refused.

## Guard against two edits of the same notes
If an agent changes a mission's notes while I have its notes editor open, saving overwrites the agent's text. Send the notes text the editor started from as `expect`, and on a mismatch show both versions instead of saving.
Done when: a browser check edits notes from the command line while the editor is open and the save is refused with both texts shown.

## Decide how the data folder is protected (blocked: user)
Today's OneNote page is password locked. Plain files rely on the Windows login and disk encryption. Open question to the user: is that enough, or is a password inside the app needed?
Done when: the user has answered and the answer is in DESIGN.md.

## Bring the existing OneNote missions in (blocked: run on the work machine)
Done on the work machine, since the data cannot leave it: the agent there reads the pasted OneNote page and creates missions through the command line.
Done when: every mission from the OneNote page is on the board.
