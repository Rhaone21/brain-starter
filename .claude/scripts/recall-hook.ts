#!/usr/bin/env node
/**
 * UserPromptSubmit hook — point the session at vault notes that look like
 * prior work on the prompt, in ANY repo (registered in ~/.claude/settings.json).
 *
 * Why a hook and not an instruction: "search the vault first" is advisory and
 * gets skipped (see .claude/rules/vault-from-another-repo.md). This makes the
 * lookup unconditional and cheap (FTS5 read, a few ms), and injects pointers
 * only when a note clears the precision gate in lib/prompt-recall.ts.
 *
 * Scope is the om server's, so a foreign repo sees exactly what `search` and
 * `recall` would serve it: exposed roots, no private notes, memories only when
 * scoped to that repo. Inside the vault every non-private note is fair game.
 *
 * Fail-open: any error means no output and exit 0; the prompt goes through.
 * Each path is injected once per session. One audit line per call lands in
 * .claude/recall-hook.jsonl (gitignored, rotated at 1 MB).
 * Set OM_RECALL=off to disable.
 */

import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readStdinJson, writeHookOutput, debug } from "./lib/hook-io.ts";
import { claimUnseen } from "./lib/hint-state.ts";
import { resolveVaultRoot, readManifest, safeMemoryRoot } from "./lib/mcp-context.ts";
import { resolveQmdIndex, resolveIndexStorePath } from "./lib/session-start.ts";
import { allowedSearchPaths, isPrivate, resolveExposure } from "./lib/mcp-exposure.ts";
import { pathKey } from "./lib/mcp-qmd-client.ts";
import { callerProject, normalizePath } from "./lib/mcp-caller.ts";
import { parseFrontmatter, recall } from "./lib/memory-recall.ts";
import { readHead } from "./lib/read-head.ts";
import { readFrontmatterKeys } from "./lib/frontmatter.ts";
import { MAX_HITS, formatRecall, projectNotes, rankNotes } from "./lib/prompt-recall.ts";

type HookInput = {
	readonly prompt?: unknown;
	readonly cwd?: unknown;
	readonly session_id?: unknown;
	readonly hook_event_name?: unknown;
};

const AUDIT_MAX_BYTES = 1024 * 1024;

function audit(vaultRoot: string, entry: Record<string, unknown>): void {
	try {
		const path = join(vaultRoot, ".claude", "recall-hook.jsonl");
		if (existsSync(path) && statSync(path).size > AUDIT_MAX_BYTES) renameSync(path, `${path}.1`);
		appendFileSync(path, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
	} catch {
		// The log is diagnostic; losing a line must never cost the prompt.
	}
}

async function main(): Promise<void> {
	if (process.env["OM_RECALL"] === "off") return;
	const input = await readStdinJson<HookInput>();
	const prompt = typeof input?.prompt === "string" ? input.prompt : "";
	if (!prompt.trim()) return;

	const started = performance.now();
	const vaultRoot = resolveVaultRoot(import.meta.url);
	const cwd = typeof input?.cwd === "string" && input.cwd ? input.cwd : process.cwd();
	const inVault = (normalizePath(cwd) + "/").startsWith(normalizePath(vaultRoot) + "/");

	let manifestRaw: string | null = null;
	try {
		manifestRaw = readFileSync(join(vaultRoot, "vault-manifest.json"), "utf8");
	} catch {
		manifestRaw = null;
	}
	const manifest = readManifest(vaultRoot);
	const index = resolveQmdIndex(manifestRaw, vaultRoot) ?? "index";
	const dbPath = resolveIndexStorePath(index, process.env, homedir());
	if (!existsSync(dbPath)) return debug(`recall: no qmd store at ${dbPath}`);

	const memoryRoot = safeMemoryRoot(manifest["memory_root"]);
	const project = inVault ? null : callerProject([{ uri: pathToFileURL(cwd).href }]);

	// Scope, decided once per call. Lazy: most prompts never reach it.
	let allowedKeys: Set<string> | null = null;
	let servedMemories: Set<string> | null = null;
	const allow = (path: string): boolean => {
		const key = pathKey(path);
		if (key.startsWith("templates/") || key.startsWith(".claude/")) return false;
		if (!inVault) {
			if (key.startsWith(pathKey(memoryRoot) + "/")) {
				servedMemories ??= new Set(recall(vaultRoot, { project }, { root: memoryRoot }).map((m) => pathKey(m.rel)));
				if (!servedMemories.has(key)) return false;
			} else {
				allowedKeys ??= allowedSearchPaths(vaultRoot, resolveExposure(vaultRoot, manifest, memoryRoot));
				if (!allowedKeys.has(key)) return false;
			}
		}
		if (isPrivate(join(vaultRoot, path))) return false;
		// Index notes are routers; this hook is the router. Point past them.
		const { tags } = readFrontmatterKeys(readHead(join(vaultRoot, path)) ?? "");
		return !tags.some((t) => t === "index" || t === "moc");
	};

	// Imported here, not at the top: node:sqlite needs a flag before Node 22.13,
	// and a failed static import would crash the hook instead of failing open.
	// `readOnly` is cast because the pinned @types/node predates it.
	const { DatabaseSync } = await import("node:sqlite");
	const db = new DatabaseSync(dbPath, { readOnly: true } as ConstructorParameters<typeof DatabaseSync>[1]);
	let ranked;
	try {
		ranked = rankNotes(db, prompt, allow);
		// The repo's own notes fill whatever the prompt left: prompt hits are the
		// more specific answer, so they come first.
		const taken = new Set(ranked.hits.map((h) => h.path));
		const own = projectNotes(db, project, allow).filter((h) => !taken.has(h.path));
		ranked = { ...ranked, hits: [...ranked.hits, ...own].slice(0, MAX_HITS) };
	} finally {
		db.close();
	}

	const sessionId = typeof input?.session_id === "string" && input.session_id ? input.session_id : null;
	const fresh = sessionId
		? new Set(claimUnseen(join(vaultRoot, ".claude", "scripts", ".recall-state.json"), sessionId, ranked.hits.map((h) => h.path)))
		: null;
	const hits = ranked.hits
		.filter((h) => !fresh || fresh.has(h.path))
		.map((h) => {
			const fm = parseFrontmatter(readHead(join(vaultRoot, h.path)) ?? "");
			const d = fm["description"];
			return { ...h, description: typeof d === "string" && d ? d : null };
		});

	const text = formatRecall(vaultRoot, hits);
	audit(vaultRoot, {
		project: project ?? (inVault ? "(vault)" : null),
		terms: ranked.terms,
		hits: ranked.hits.map((h) => ({ path: h.path, ev: Math.round(h.evidence * 10) / 10, cov: Math.round(h.coverage * 100) / 100, n: h.matched })),
		injected: text ? hits.map((h) => h.path) : [],
		ms: Math.round(performance.now() - started),
	});
	if (!text) return;

	const eventName = typeof input?.hook_event_name === "string" ? input.hook_event_name : "UserPromptSubmit";
	writeHookOutput(eventName, text);
}

try {
	await main();
} catch (e) {
	debug(`recall: failed open: ${e instanceof Error ? e.message : String(e)}`);
}
process.exit(0);
