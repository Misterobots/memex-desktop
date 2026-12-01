# Teams

A **team** decides who works on a run and how. Each mode uses one: **Code**, **Plan**, **Collective** and **Gauntlet**. Open **Agents > Teams** to see and edit them.

## What a team has

- **Members**: slots filled by agents, each with a **Count** (how many run at once, or *auto* to let the coordinator decide) and a **Runs on** choice: Memex's own agent, or [Claude Code or Codex](external-agents.md).
- **Edges**: how members relate. An edge goes *from* one member *to* another with a kind:
  - *delegates to*: hands work down,
  - *reviewed by*: its work is checked by the other,
  - *consults*: may ask an [expert](experts.md),
  - *observes*: watches without acting,
  - *escalates to*: hands problems up.
- **Culture and limits**: *how this team works*, shared norms every member reads; how many members may run in parallel (1–8); and who judges the result (you, or a judge agent).
- **Loop**: how the run proceeds: a single pass, a Collective debate, a Gauntlet build-and-critic loop, or a custom [workflow](workflows.md).

## Editing a team

1. Choose the team in the list.
2. Change members, counts, edges or culture.
3. **Save team**. Your edit is saved as your own version of the team and used from the next run.
4. **Remove my changes** puts the built-in team back.

To add one of your own agents, use **Deploy one of your agents**: pick the agent and the member slot it should fill.

## How far members may reach

Each member has a peer policy that limits what it may do to other members' work:

- **full** (default): may pick up and change any open work in the run,
- **advise**: may only comment on others' work,
- **no-intervention**: only its own work.

If a member tries to take over work its policy doesn't allow, Memex continues that work as a new item instead of failing the run.

## Sharing

**Export .memexteam** saves the team, its agents and skills as one file. See [Sharing teams](bundles.md).
