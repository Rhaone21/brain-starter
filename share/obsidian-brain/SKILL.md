---
name: obsidian-brain
description: Use the user's Obsidian vault as a second brain. Trigger when the user says "ingat", "remember", "catat ke brain", "cek brain/vault", "second brain", "apa yang sudah kita putuskan", asks about past decisions, gotchas, runbooks or project history, or wants Claude memories synced into Obsidian.
---

# Obsidian Brain

Vault: `{{VAULT}}`

## Layout that matters

| Path | Holds |
|------|-------|
| `brain/North Star.md` | goals, current focus |
| `brain/Key Decisions.md`, `brain/Patterns.md`, `brain/Gotchas.md` | durable knowledge, one topic per note |
| `brain/Claude Memory.md` + `brain/claude-memory/<project>/` | generated mirror of `~/.claude` memories; never hand-edit. Check the `project/<name>` tag before applying a project-specific rule elsewhere |
| `work/active/`, `work/archive/` | project notes |
| `reference/` | runbooks, docs |
| `templates/` | note templates |
| `memories/YYYY/MM/` | cross-repo lessons, written by the `om` MCP server |
| `inbox/` | work records filed by `record_work` |

## Reading (from any repo)

Prefer the `om` MCP server:

- `search`: find notes by meaning or keyword. Start here.
- `expand`: links and backlinks of a known note.
- `recall`: lessons scoped to the current repo.
- `health`: run first when search returns nothing or errors.

The first `search` after a cold start loads local QMD models and can take a minute or more. A slow call is not an empty vault.

If `om` search fails, `grep -ril "<term>"` in `brain/`, `work/` and `reference/`, then read the matching note.

## Writing

- From another repo: `remember` for a lesson true beyond this repo, `record_work` for what happened in this repo.
- `remember` requires `title`, `body` (at least 40 characters) and `confidence`: `verified` (give `verification`: how you know), `inferred`, or `unverified`. Default `scope` is `project`; use `general` only for lessons true everywhere.
- To correct a memory, `remember` again with `supersedes: ["<old exact title>"]`; memories are append-only.
- Inside the vault: edit the matching `brain/` topic note directly. Frontmatter needs `date`, `description`, `tags`; use `[[wikilinks]]`; every new note links to at least one existing note.
- Never edit `brain/claude-memory/` or `memories/` by hand.
- Never write passwords, tokens or keys into the vault.

## Syncing Claude memories into the vault

A Claude Code hook refreshes the mirror after any Write/Edit to a memory file or `~/.claude/CLAUDE.md`. After changes made another way, run it by hand:

```bash
python3 "{{VAULT}}/.scripts/export-claude-memory.py"
```

## Working inside the vault

`cd` into the vault and start the agent there: its `AGENTS.md`, rules, hooks and `/om-*` commands (`/om-standup`, `/om-dump`, `/om-wrap-up`) load automatically.
