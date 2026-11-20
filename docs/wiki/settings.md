# Settings reference

Open **Settings** from the sidebar, or press Ctrl+K and type a section name. Settings are grouped into categories.

## General & Appearance

| Section | What it's for |
|---|---|
| Appearance & layout | Text scale, density, panels, and the colour theme. |
| Memex Code | Turn the Code workspace on or off. |
| App | Version, launch at login, and updates. |
| Keyboard Shortcuts | The system-wide shortcuts (see [Search and shortcuts](search-and-shortcuts.md)). |

## Models & Providers

| Section | What it's for |
|---|---|
| Model providers | API keys for cloud providers (OpenRouter, Anthropic, OpenAI, Google, NVIDIA, GitHub Models…). Keys are stored encrypted and can't be shown again. |
| Local LLMs | Ollama and other local tools, with a hardware wizard that discovers your models. |
| Model hosts | Machines that serve models, on this computer or your network, and their memory. |
| Add or import a model | Pull a model or import a GGUF / Modelfile into Ollama. |
| Embeddings | The model used for memory and search. |

## Runtime & Routing

| Section | What it's for |
|---|---|
| Routing | The active profile and where the agent runtime is (this PC, your network, or an external URL). |
| Built-in Memex runtime | The local runtime Memex starts in the background. |
| PocketPal phone access | Pair a phone running PocketPal to follow runs and approve actions. |
| CLI and MCP bridge | Turn on the bridge for the `memex` command (see [The memex CLI](cli-and-mcp.md)). |
| External agents | Claude Code and Codex: consent, API keys and the harness image (see [Claude Code and Codex members](external-agents.md)). |
| GPU lanes | Which GPU serves which role (coordinator, coder, architect, verifier…). |

## Workspace & Safety

| Section | What it's for |
|---|---|
| Permission Mode | How much file and command access needs your approval: trusted, workspace only, or ask. |
| Workspace Roots | The folders that count as inside the workspace. With none set, every path counts as inside. |
| Hooks | Commands to run at points in an agent's lifecycle. |

## Tools & Integrations

| Section | What it's for |
|---|---|
| Skill Registry | Skills, agent flows and plugins. |
| MCP Bridge | MCP servers agents can use. |
| Homelab MCP servers | MCP servers on your network. |
| GitHub — Pull Requests | Connect GitHub so Memex can open pull requests (always previewed and confirmed first). |
| Development Tool Setup | Build tools for game development (Unreal Engine). |
| decomp.wtf agents | Agents for the decomp.wtf decompilation tool. |
| Browser Extension | The Chrome extension bridge. |

## Account & Access

| Section | What it's for |
|---|---|
| Identity | Your user name, email and organisation. |
| User permissions (administrator) | Which features each user may use. Administrators only. |
