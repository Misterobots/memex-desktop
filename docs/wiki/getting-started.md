# Getting started

## What you need

- **Windows 10 or 11, 64-bit.** The Code sandbox needs **WSL 2**; Memex can turn it on for you, with your permission.
- **For local models:** [Ollama](https://ollama.com) and a GPU with enough memory for the models you want. Memex can also use Ollama running on another machine on your network.
- **For cloud models (optional):** an API key from the provider (Anthropic, OpenAI, OpenRouter and others).

## Install

1. Download `Memex Desktop Setup <version>.exe` from the project's releases.
2. Run it. It installs for your user account, no administrator rights needed.
3. Memex starts its built-in runtime in the background the first time it opens. That can take a minute.

## The setup wizard

The first time you open Memex, a setup wizard walks you through:

- **Your models.** Memex looks for Ollama and the models you already have, and suggests a setup for your hardware. You choose a run style:
  - **Multi-model**: each role (chat, code, the Collective's coordinator and critic) can use a different model. Ollama swaps models in and out as needed.
  - **One pinned model**: one model stays loaded on one GPU and every role uses it. Better when your card only has room for one.
- **Cloud providers**, if you want them: paste an API key. Keys are stored encrypted on this machine and can't be shown again.
- **The sandbox** for Code. Choose **Set up sandbox**. Memex installs a small Linux system in WSL 2 and a container engine inside it. Your project files are never run on your computer directly; agents work in a container.

You can change all of this later in [Settings](settings.md).

## Your first run

1. **Chat:** type a message and press Enter. Pick a model from the model picker if you want a different one.
2. **Code:** switch to Code at the top of the sidebar, open a project folder and describe a task, for example *"Add a --verbose flag to the CLI and a test for it."*
3. Watch the run: each agent appears as a card showing what it is doing.
4. When it finishes, review the changes in **Review**, then accept or reject the result. See [Runs, review and judgment](runs-and-review.md).

## Next

- [Chat, Code and the modes](modes.md)
- [Agents](agents.md) and [Teams](teams.md) to change how runs are staffed
- [Troubleshooting](troubleshooting.md) if something doesn't start
