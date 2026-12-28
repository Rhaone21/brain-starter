## Second Brain (Obsidian vault)

Past decisions, gotchas, runbooks and project history live in the vault at `{{VAULT}}`, reachable from any repo through the `om` MCP server.

- Before a non-trivial task, call `om` `search` with the task topic or repo name, and `recall` for lessons scoped to this repo. Say what came back, or "nothing recorded on this". Do not rebuild context from scratch when the vault has it.
- A prompt may arrive with a "Vault recall" block listing notes that look like prior work. If one matches the task, read it before guessing.
- A note tagged `project/<name>` belongs to that project: check it fits before applying it elsewhere.
- When you work something out that the vault did not have, record it: `remember` for a durable lesson, `record_work` for what happened in this repo.
- Never store passwords, tokens or keys in the vault. Never put local absolute paths or session URLs from the vault into a repository.
