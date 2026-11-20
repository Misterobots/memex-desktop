# Domain experts

A **domain expert** is an agent that answers questions and never does work. Think of a security reviewer, your company's API conventions, or a specialist in a library your team uses. Team members ask an expert when they're unsure; the expert answers from its sources and cites them.

## What an expert can and can't do

- **Read only.** An expert can read files, search, read your knowledge base and look things up on the web. It can't write files, run commands or use git. Memex enforces this in code, whatever the expert's settings say.
- **Cites its sources.** Every answer names where it came from.
- **Never owns work.** It doesn't take a parallel slot and can't pick up or close work items.
- **Has a budget.** Each expert has a limit on consultations per run (10 by default); the team can set a lower one. Once it's used up, further questions are refused, and the refusal says so.

Every consultation gets an id like `consult-1a2b3c4d`. A member that consulted an expert must cite that id in its evidence, so you can see which advice it relied on.

## Creating an expert

1. **Agents > New domain expert.**
2. In the **Expert** section of the guidance pane, fill in:
   - **Domain**: what it knows about, in a few words.
   - **Charter**: what it answers and what it refuses.
   - **Knowledge sources**: where it looks: your knowledge base, a folder path, a URL, or the web. Use **Add source** for each.
3. Add it to a team, and draw a *consults* edge from each member that may ask it (see [Teams](teams.md)).

## Asking an expert yourself

From a terminal or Claude Code: `memex_experts` lists experts and `memex_consult_expert` asks one (see [The memex CLI and MCP server](cli-and-mcp.md)).

Experts also learn: whether their advice held up is written as a [lesson](lessons.md).
