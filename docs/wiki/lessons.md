# Lessons

Agents learn from their runs. Each role (coder, verifier, coordinator…) keeps **lessons**: short notes like *"Run the migration tests before claiming a schema change is done."* Before a member starts work, Memex gives it the lessons that fit the task.

## When lessons are written

Memex writes a lesson when:

- a run ends (what happened, for the coordinator),
- an agent got stuck and was nudged out of it,
- a verifier or critic failed someone's work, with the reason,
- you corrected an agent,
- a Collective objection was resolved,
- an expert's advice turned out right or wrong.

Lessons are stored in Memex's memory service. If it isn't reachable, agents are told that lessons were unavailable and to check the current state themselves.

## Curating lessons

Open **Agents > Lessons** and pick a role.

| Action | What it does |
|---|---|
| **Edit** | Change the lesson text. |
| **Pin** | Always give this lesson to the role, even when it doesn't look related. Pinned lessons show a 📌. |
| **Retire** | Stop using it, but keep it. Retired lessons are hidden unless you show them, and can be restored. |
| **Delete** | Remove it for good. You can undo right after. |
| **Promote…** | Copy it up a level (below). |

## Promoting a lesson

A lesson that applies beyond one role can be promoted:

- **to a team**: added to the team's culture, which every member reads;
- **to the project**: added to `.memex/guidance.md` in the project, which every agent working on that project reads.

Promotion shows you the text before and after (**Will change …**). Nothing is written until you confirm.

## Finding lessons

Press **Ctrl+K** and type: active lessons show up in the results. Picking one opens that role's lessons. See [Search and shortcuts](search-and-shortcuts.md).
