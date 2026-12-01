"""
tool_defs.py — canonical DEV_TOOL_DEFINITIONS list.

Shared by both main.py (Memex dev harness) and
coordination/devharness_worker.py (Swarm workers on DevHarness).
Keeping it here avoids importing main.py (FastAPI app) from library code.
"""

DEV_TOOL_DEFINITIONS = [
    {
        "type": "function",
        "function": {
            "name": "read_file",
            "description": "Read the contents of a file from the dev sandbox workspace. Pass offset and limit to read a specific line range.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "File path relative to /workspace (e.g. 'src/app.py')",
                    },
                    "offset": {
                        "type": "integer",
                        "description": "Optional 1-based line number to start reading from.",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Optional maximum number of lines to read.",
                    },
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write_file",
            "description": (
                "Write or overwrite a file in the dev sandbox workspace. "
                "Use this (not shell redirection or heredocs) to create files, especially "
                "content containing backslashes, Windows paths, or regex escapes."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "File path relative to /workspace",
                    },
                    "content": {
                        "type": "string",
                        "description": "Complete new content for the file",
                    },
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_directory",
            "description": "List the contents of a directory in the dev sandbox workspace.",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Directory path relative to /workspace (default: '.')",
                    }
                },
                "required": [],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "run_command",
            "description": (
                "Execute a shell command in the dev sandbox. "
                "The sandbox has Python 3, Node.js 20, git, and common build tools. "
                "Use this to run tests, build projects, etc. To install software, use install_tool. "
                "Run ONE command per call. Do not write or edit files from the shell "
                "(no heredocs, echo/cat redirection, or sed -i, and no shell-escaped content "
                "or Windows paths): use write_file or edit_file."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {
                        "type": "string",
                        "description": "Bash command to execute",
                    },
                    "cwd": {
                        "type": "string",
                        "description": "Working directory relative to /workspace (optional)",
                    },
                },
                "required": ["command"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit_file",
            "description": (
                "Make a precise edit to an EXISTING file by replacing an exact string. "
                "Prefer this over write_file, and over any shell edit, for changes to existing files. old_string must "
                "match exactly (including whitespace/indentation) and be unique unless "
                "replace_all is true. Returns a unified diff of the change."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "File path relative to /workspace"},
                    "old_string": {"type": "string", "description": "Exact text to replace (unique unless replace_all)"},
                    "new_string": {"type": "string", "description": "Replacement text"},
                    "replace_all": {"type": "boolean", "description": "Replace all occurrences (default false)"},
                },
                "required": ["path", "old_string", "new_string"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "glob",
            "description": "Find files by glob pattern (e.g. '**/*.py', 'src/*.ts'). Returns matching paths; respects .gitignore.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Glob pattern, e.g. '**/*.py'"},
                },
                "required": ["pattern"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "grep",
            "description": "Search file contents for a regex (ripgrep). Returns matching lines as file:line: text.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {"type": "string", "description": "Regex pattern to search for"},
                    "path": {"type": "string", "description": "File or dir to search (default: whole workspace)"},
                    "ignore_case": {"type": "boolean", "description": "Case-insensitive (default false)"},
                    "glob": {"type": "string", "description": "Only search files matching this glob, e.g. '*.py'"},
                },
                "required": ["pattern"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "git",
            "description": (
                "Run a git command in the workspace. command is one of: status, diff, log, add, "
                "commit, branch, show, init. Supply 'message' for commit; optionally 'paths' for add/diff."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "command": {"type": "string", "description": "status|diff|log|add|commit|branch|show|init"},
                    "message": {"type": "string", "description": "Commit message (required for commit)"},
                    "paths": {"type": "array", "items": {"type": "string"}, "description": "File paths for add/diff"},
                },
                "required": ["command"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "TodoWrite",
            "description": (
                "Record or update your task list for the current request. Use it to plan multi-step "
                "work and to mark steps in_progress/completed as you go. Pass the FULL list each time."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "todos": {
                        "type": "array",
                        "description": "The complete, current todo list",
                        "items": {
                            "type": "object",
                            "properties": {
                                "content": {"type": "string", "description": "What the step does"},
                                "status": {
                                    "type": "string",
                                    "enum": ["pending", "in_progress", "completed"],
                                    "description": "Step status",
                                },
                                "activeForm": {"type": "string", "description": "Present-continuous label shown while in progress"},
                            },
                            "required": ["content", "status"],
                        },
                    },
                },
                "required": ["todos"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "Task",
            "description": (
                "Delegate a focused, self-contained sub-task to an autonomous subagent in the sandbox. "
                "Use for well-scoped work (e.g. 'investigate how X works', 'implement and test module Y'). "
                "The subagent runs to completion and returns a summary; it cannot spawn further subagents. "
                "When the user asks for work to be split across agents or assigns work to workers, use this tool "
                "for those assignments rather than doing them yourself. Any approval the user's permission mode "
                "requires is requested for you."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "description": {"type": "string", "description": "Short label for the sub-task"},
                    "prompt": {"type": "string", "description": "The full, self-contained instruction for the subagent"},
                    "persona": {
                        "type": "string",
                        "description": (
                            "Role or Pioneer persona for the subagent (e.g. 'coder', 'researcher', 'architect', "
                            "'verifier', 'devops', 'analyst', 'turing', 'lovelace', 'knuth', 'dijkstra', 'hopper')"
                        ),
                    },
                    "framework": {
                        "type": "string",
                        "description": (
                            "Thinking framework to govern subagent reasoning (e.g. 'first_principles', "
                            "'falsification', 'presumption_of_error', 'evidence_ladder', 'premortem', 'inversion')"
                        ),
                    },
                    "subagent_type": {
                        "type": "string",
                        "description": "Legacy alias for persona.",
                    },
                },
                "required": ["description", "prompt"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "Search the web; returns top results (title, url, snippet). Use to look up docs, errors, or library/API usage.",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "Search query"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "web_fetch",
            "description": "Fetch and read a web page as text (e.g. a documentation page). Provide the full URL.",
            "parameters": {
                "type": "object",
                "properties": {"url": {"type": "string", "description": "Full URL to fetch"}},
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "kb_search",
            "description": (
                "Search the Memex knowledge base (PgVector) for relevant prior art, architectural "
                "decisions, and reusable patterns. Use before implementing a feature to see if the "
                "KB has existing context on the problem."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Natural-language search query"},
                    "limit": {"type": "integer", "description": "Max results to return (default 5, max 8)"},
                },
                "required": ["query"],
            },
        },
    },
]


# Workers in a coordinated run only (plan C3, WORK_ITEMS.md section 6). Not in DEV_TOOL_DEFINITIONS:
# outside a run there is no work-item board to promote onto.
PROMOTE_TODO_TOOL = {
    "type": "function",
    "function": {
        "name": "promote_todo",
        "description": (
            "Turn one of your TodoWrite items into a work item on the run's task board, so it is tracked, "
            "handed to a member and resumed after a restart. Todos stay private to you unless promoted. "
            "Use it for work you will not finish yourself or that must outlive this turn."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "index": {"type": "integer", "description": "0-based position in your latest TodoWrite list"},
                "destination": {"type": "string", "description": "Member role that should own it (default: your role)"},
            },
            "required": ["index"],
        },
    },
}


# Workers in a coordinated run, when at least one expert exists (plan G2). Not in DEV_TOOL_DEFINITIONS.
CONSULT_EXPERT_TOOL = {
    "type": "function",
    "function": {
        "name": "consult_expert",
        "description": (
            "Ask a domain expert for advice. The expert reads and researches but never edits; it answers with "
            "ASSESSMENT, GUIDANCE, REFERENCES, RISKS, CONFIDENCE and OUTSIDE MY DOMAIN, or asks you a clarifying "
            "question first (answer it by calling again with consult_id and answer). Each run has a consult cap. "
            "Cite the consult id in your EVIDENCE when you rely on the advice."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "expert": {"type": "string", "description": "Expert id or domain, e.g. \"tax\""},
                "question": {"type": "string", "description": "What you need to know, specifically"},
                "context_refs": {"type": "array", "items": {"type": "string"},
                                 "description": "Files, URLs or work item ids the expert should look at"},
                "consult_id": {"type": "string", "description": "To answer the expert's clarifying question"},
                "answer": {"type": "string", "description": "Your answer to the clarifying question"},
            },
        },
    },
}
