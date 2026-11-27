# Mission board

This is a private board for the missions of one team lead. Missions are plain files in a data folder on your computer. A small program shows them as a board in your browser, and a command line lets an AI agent make the same changes.

## What to copy and what to install

Copy the whole repository folder to the work machine. It holds `start.cmd`, `app`, `sample-data` and the guide files. Do not copy `node_modules`; there is none.

Install Node.js 18 or newer on the work machine. Nothing else is needed. No internet is used when it runs.

## Starting it

Double-click `start.cmd`. The first time, it asks you to choose a password (nothing shows while you type; type it twice). Then a black window stays open, the board starts, and your browser opens at `http://localhost:4173/` after a moment. Keep the window open while you use the board. Close the window to stop it.

The browser asks for the password. The board stays open until you close the browser or press "Lock", next to the theme button. Restarting the board asks again.

If the window shows a message and stays open, read it. If it says the port is in use, the board is probably already running in another window.

## The password

The password only keeps other people out of the board in your browser. The data folder itself is protected by your Windows login and disk encryption, and the command line does not ask for a password. The password is stored as a hash in `password.txt` in the data folder, and the daily backup copies it.

To set a new password, or if you forgot it, run this in a command prompt, in the repository folder. It needs no old password:

```
node app\missions.mjs --data "%USERPROFILE%\missions-data" password
```

It asks twice and shows nothing while you type. The new password counts at once. If `password.txt` is deleted, the board refuses to start until you run this command.

## Where the data lives

The data folder is `missions-data` in your user folder (`%USERPROFILE%\missions-data`). The first start creates it empty. To use another folder, set the environment variable `MISSIONS_DATA` to its full path before starting.

To move the data, close the board, copy the whole folder to its new place, and set `MISSIONS_DATA` to the new path.

Once per day, the first start makes a backup of the whole data folder. It goes to a folder named `backups` beside the data folder, in a subfolder named by date, for example `backups\2026-11-25`. The last 14 days are kept.

## The board

The board shows every open mission, most important first. Drag a mission to change its importance or status. Open a mission to see its notes, mails, links, people and work periods. The "what changed" list has an undo button.

## Changing things by text

Type lines like these in "change by text" on the board, or have the agent run them. The agent's rules are in `AGENT-GUIDE.md`.

```
M-013 above M-009
M-008 status: blocked -> can start
M-006 due 2026-12-20
M-006 waiting on: Dana in Legal
M-011 add Noa
new: Clean the wiki
```

## When something looks wrong

Check the data. In a command prompt, in the repository folder:

```
node app\missions.mjs --data "%USERPROFILE%\missions-data" check
```

It says `OK: no problems found.` or lists what is wrong.

Take back the last change:

```
node app\missions.mjs --data "%USERPROFILE%\missions-data" undo
```

To restore a backup, close the board. Rename the broken data folder (for example to `missions-data-broken`). Copy the dated folder from `backups` to where the data folder was, and name it `missions-data`. Start the board again.

## Running the tests

```
node --test app/test/
```

The last lines show `# fail 0` when everything passes. The tests use copies of `sample-data` and never touch your data.
