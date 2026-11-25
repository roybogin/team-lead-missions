---
doc: todo-archive
purpose: finished tasks, newest last
---

# TODO archive

## Brainstorm the mission model — 2026-11-25
Outcome: the Jira plan was dropped. The project is now a private mission board over plain files, with a local server for dragging and a command line for an AI agent; see DESIGN.md. Three Jira-era tasks (Jira permissions, two-week Jira pilot, GLM helper through a Jira MCP server) were removed as no longer relevant. Checked: the user tried `prototype/board.html` and called it "awesome for an initial product".

## Build the file store and the change engine — 2026-11-25
Outcome: `app/lib/format.mjs`, `changes.mjs` and `store.mjs` read and write the data folder, apply change groups atomically, log them and undo them; `sample-data/` holds the 15 invented missions. Built by an Opus agent. Checked: `node --test app/test/` passes 50 of 50, and a separate 31-check acceptance script written only from DESIGN.md passes (text changes, CRLF and unknown-key round trip, invalid group writes nothing, undo of new missions and mails, undo refused after an outside edit). Not run on Windows or Node 18/20.
