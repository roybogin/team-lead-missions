# Brainstorm prompt (Fable)

```
I'm a team lead. Brainstorm with me how to model and run my team's missions, then choose the tool. Jira is available but the dashboard does NOT have to be Jira. Ask questions one at a time, challenge my assumptions, and propose a concrete design.

Context:
- I run many missions at once: lots of very short tasks plus features and full 3-month projects.
- Today it's a OneNote page and it fails: I can't keep track of status, urgency, who does what, who CAN do what, and the related mails and data.
- I struggle to decide who does what. I want a ranked list of the missions I've created, and I want to see which missions are missing information.
- Environment: internal company network with Jira (self-hosted, Data Center) and an LLM (GLM 5.3). Jira is just the default; other self-hosted tools (Plane, OpenProject…) or a small dashboard on top of Jira data are all fine. I can install software, and public, well-known tools are easier to get approved. I may not have Jira admin rights (custom fields may need an admin; labels and components don't).

Work through:
1. The mission model: which fields every mission needs vs only big projects (status, urgency, impact, effort, owner, required skills, due date, links to mail/data). Keep it minimal.
2. Statuses and an urgency/priority scale I'll actually use.
3. Hierarchy: project → mission → subtask, and how small one-off missions fit.
4. Skills: a simple "who can do what" table (person × skill × level) and where it lives.
5. Assignment: a decision rule for who gets a mission (skill, load, growth), and how GLM could suggest owners from Jira plus the skills table.
6. "Needs info" rules: exactly which empty fields flag a mission (as JQL if we stay on Jira).
7. Tool choice: Jira vs an alternative vs a custom dashboard on Jira data — compare against my needs and recommend one.
8. A weekly routine: triage, ranking, review.
End with: the recommended tool, the field list mapped onto it, the statuses, the "needs info" and ranking views for the dashboard, and a 2-week pilot plan starting from my current OneNote missions.
```
