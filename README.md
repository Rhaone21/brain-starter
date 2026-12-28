# Brain Starter

A second brain for AI coding agents. Notes are stored as Markdown files on your own computer (an Obsidian vault), and your agent can search them from any project folder.

This repo contains only the system. The note folders are empty and yours to fill.

## What you get

- **`om` MCP server**: `search`, `recall`, `expand`, `remember`, `record_work`.
- **Automatic recall**: every prompt is matched against past notes. If something is relevant, the agent gets a pointer to the note.
- **Claude Code memory sync** into the vault, so memories from one project can be found from another.
- **`/om-*` commands** inside the vault, such as `/om-standup`, `/om-dump`, and `/om-wrap-up`.
- **Brain graph**: an offline browser view of how your notes connect.
- **Templates** for work notes.

## How it works

```mermaid
flowchart TD
    A([You write a prompt]) --> B{Any matching<br/>past notes?}
    B -->|Yes| C[Recall hook points<br/>the agent to the notes]
    B -->|No| D
    C --> D[Agent works on the task]
    D <-->|search, recall, expand| M[om MCP server]
    M <--> I[(Local search index<br/>QMD)]
    I --- V[(Vault<br/>Markdown files)]
    D --> E{Anything new<br/>worth remembering?}
    E -->|General lesson| F[remember<br/>memories/]
    E -->|Project work| G[record_work<br/>inbox/]
    E -->|No| H([Done])
    F --> V
    G --> V
    K[Claude Code memory<br/>~/.claude] -->|copied automatically| V
    V -.->|reused in the<br/>next session| B
```

1. **Recall.** Before the agent starts, your prompt is matched against past notes. The agent only receives pointers to them, three per prompt at most. If nothing matches, nothing is added.
2. **Work.** The agent opens the relevant notes or searches on its own through the `om` server.
3. **Record.** Decisions, gotchas, and finished work are saved to the vault and can be found in the next session, including from other projects and agents.

Automatic recall works in Claude Code and Gemini CLI. Other agents search on their own through `om`.

What is in the vault:

| Folder | Contents |
|---|---|
| `brain/` | goals, decisions, patterns, and gotchas |
| `memories/` | lessons the agent saved with `remember` |
| `inbox/` | work notes saved with `record_work`, waiting to be sorted |
| `work/` | active project notes and their archive |
| `org/`, `perf/` | people, teams, and achievement notes |
| `reference/` | documents and guides |

## Agent support

| Agent | Search and record (`om`) | Automatic recall per prompt | Memory sync |
|---|---|---|---|
| Claude Code | yes | yes | yes |
| Gemini CLI | yes | yes | no |
| Codex CLI | yes | no, relies on the instructions in `AGENTS.md` | no |
| Other agents with MCP support | yes, manual setup | no | no |

## Install

You need [Node.js](https://nodejs.org) 22.13 or later, git, and at least one of the agents above. Python 3 is used for the Claude memory sync. [Obsidian](https://obsidian.md) is optional, for reading your notes comfortably.

```bash
git clone https://github.com/Rhaone21/brain-starter.git my-brain
cd my-brain
node install.mjs --dry-run   # preview the changes first
node install.mjs
```

Without git: use **Code > Download ZIP**, extract it, then run the last two commands.

Pick a permanent location for the folder, because your agent configuration points to it. If you move it, remove the old setup (see [Uninstall](#uninstall)) and run `node install.mjs` again.

The local search models are downloaded on first use, about 2.6 GB in total. The first search can take more than a minute.

Then restart your agent and try:

> remember: this project uses pnpm, not npm

> check the brain, what have we decided about this project?

Also fill in `brain/North Star.md` with your goals and focus.

### What the installer changes

| Agent | Files |
|---|---|
| Claude Code | `om` server (through `claude mcp add`), `~/.claude/settings.json`, `~/.claude/CLAUDE.md`, `~/.claude/skills/obsidian-brain/SKILL.md` |
| Codex CLI | `om` server (through `codex mcp add`), `~/.codex/AGENTS.md` |
| Gemini CLI | `~/.gemini/settings.json`, `~/.gemini/GEMINI.md` |

Existing content is kept. Files the installer edits are first copied to `<file name>.bak-brain`. The installer also installs the global npm package `@tobilu/qmd` if it is missing; skip that with `--no-qmd`.

### Other agents

Add this to your agent's MCP configuration, then copy `share/instructions.md` into its instruction file and replace `{{VAULT}}` with the path to your vault:

```json
{
  "mcpServers": {
    "om": {
      "command": "node",
      "args": ["/path/to/my-brain/.claude/scripts/om-mcp.mjs"]
    }
  }
}
```

## Other commands

```bash
sh .scripts/brain-graph/open.sh                # open the brain graph
python3 .scripts/export-claude-memory.py       # sync Claude memory manually
node .scripts/brain-graph/build.mjs            # build brain-graph.html without opening it
node install.mjs --session-notes               # also save your prompts to the vault after each Claude Code session (off by default)
```

Turn off automatic recall with the environment variable `OM_RECALL=off`.

## Update

Commit your notes first, then pull the new version:

```bash
git add -A && git commit -m "notes"
git pull --no-rebase
```

## Uninstall

1. Run `claude mcp remove -s user om` and `codex mcp remove om`. For Gemini, remove `om` from `mcpServers` in `~/.gemini/settings.json`.
2. Remove the hooks that mention `recall-hook.ts`, `export-claude-memory.py`, and `session-note.py` from the Claude and Gemini `settings.json` files.
3. Remove the block between `brain-starter:start` and `brain-starter:end` from `CLAUDE.md`, `AGENTS.md`, and `GEMINI.md`.
4. Delete the `~/.claude/skills/obsidian-brain` folder.

Your notes stay in the vault folder.

## Credits and license

Built on [obsidian-mind](https://github.com/breferrari/obsidian-mind) by Brenno Ferrari (MIT). The original documentation is in [README.upstream.md](README.upstream.md) and [ARCHITECTURE.md](ARCHITECTURE.md). If you want Zettelkasten templates, get them from [Obsidian-Templates](https://github.com/groepl/Obsidian-Templates) by Edmund Gröpl.

Added in this repo: the installer, automatic recall per prompt, Claude memory sync, session notes, and the brain graph. Also licensed under [MIT](LICENSE).
