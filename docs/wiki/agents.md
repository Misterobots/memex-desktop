# Agents

An **agent** is one member of a team: a role (coder, verifier, researcher…), a model, the tools it may use and the instructions it follows. Open **Agents** in the Code sidebar to see and build them. The Agents page has four tabs: your agents, **Teams**, **Lessons** and the **Model Arena**.

## Built-in and your own

Memex ships built-in agents for every role (coordinator, architect, coder, devops, researcher, analyst, verifier, plus the Collective's lenses and critics). You can't change a built-in directly, but anything you build or edit is saved as **your own** version, which Memex uses from the next run on. Removing your version brings the built-in back.

## Building an agent

1. In **Agents**, create a new agent and give it a name.
2. **Loadout**: equip gear from the catalog. Gear stands for the agent's model, skills and tools.
3. **Guidance** pane:
   - **Role and model**: the role it plays and the *model slot* it uses (such as `default` or `code`; Memex picks the model for each slot), or a pinned model.
   - **Guidance contract**: what the agent **Owns**, what **Done means**, what it **Returns**, and what it must **Never** do (one per line). Every agent ends its work with a short return block (what changed, the evidence, what wasn't checked, uncertainty, next step), and the contract shapes it.
   - **Notes**: free-form instructions.
   - **Skills for this agent**: skills attached to this agent only. Nothing is installed for other agents.
4. Changes save automatically.

To use your agent in runs, deploy it into a team: open **Teams**, pick the team and use **Deploy one of your agents**. See [Teams](teams.md).

## Domain experts

**New domain expert** starts an agent that answers questions instead of doing work. See [Domain experts](experts.md).

## Model Arena

The **Model Arena** tab runs the same prompt on several models side by side so you can choose which model a role should use.

## Behind the scenes

Every agent is a small YAML file (an *AgentSpec*). Built-ins live in the app's modules; yours live in your Memex data folder. Contributors can read the format in [Modules and spec files](modules-and-specs.md).
