# Welcome to Memex

Memex is a desktop app for working with AI agents on your own machine. You can chat with a model, or hand a task to a team of agents that plans it, builds it in a sandbox, checks its own work and brings the result back for you to accept.

It is **local-first**: models can run on your own GPU through Ollama, your projects stay on your disk, and agent code runs inside a sandbox container rather than on your computer directly. Cloud models (Anthropic, OpenAI and others) are optional and use your own API keys.

## What you can do

- **Chat** with local or cloud models, with long-term memory across conversations.
- **Code**: point Memex at a project folder and give it a task. An agent works in a sandboxed copy, and you review the diff before anything lands. See [Chat, Code and the modes](modes.md).
- **Build your own agents and teams**: choose their model, tools, instructions and how they work together. See [Agents](agents.md) and [Teams](teams.md).
- **Let agents learn**: each role keeps lessons from earlier runs, which you can edit, pin or promote. See [Lessons](lessons.md).
- **Ask experts**: read-only specialists that answer questions and cite their sources. See [Domain experts](experts.md).
- **Script it**: start and watch runs from a terminal or from Claude Code with the `memex` command. See [The memex CLI and MCP server](cli-and-mcp.md).

## Where to start

1. [Install Memex and run the setup wizard](getting-started.md).
2. Try a Chat, then switch to Code and open a project.
3. Read [Runs, review and judgment](runs-and-review.md) to see how Memex asks you to approve its work.

## Contributing

These pages live in the Memex repository under `docs/wiki/`. The app's Help view and the website both read them from there. See [Writing these docs](writing-docs.md) for how to add or change a page.
