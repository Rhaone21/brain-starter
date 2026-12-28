#!/usr/bin/env node
/**
 * Connect this vault to the AI agents installed on this machine.
 *
 *   node install.mjs                  install
 *   node install.mjs --dry-run        show what would change, change nothing
 *   node install.mjs --session-notes  also file a note with your prompts after each Claude Code session
 *   node install.mjs --no-qmd         skip the search engine (QMD) and its index
 *
 * Safe to re-run. An existing file is copied to <file>.bak-brain before its
 * first change. An `om` server that already points elsewhere is left alone.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const VAULT = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();
const WIN = process.platform === "win32";
const PY = WIN ? "python" : "python3";
const flags = new Set(process.argv.slice(2));
const DRY = flags.has("--dry-run");
const KNOWN = ["--dry-run", "--session-notes", "--no-qmd"];
const unknown = [...flags].filter((f) => !KNOWN.includes(f));
if (unknown.length) fail(`Unknown option: ${unknown.join(" ")}. Available: ${KNOWN.join(" ")}`);

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) fail(`Node.js 22.13 or later is required, found ${process.versions.node}.`);

const OM = join(VAULT, ".claude", "scripts", "om-mcp.mjs");
const TS = "node --disable-warning=ExperimentalWarning --experimental-strip-types";
const RECALL = `${TS} "${join(VAULT, ".claude", "scripts", "recall-hook.ts")}"`;
const problems = [];

function fail(msg) {
	console.error(`ERROR: ${msg}`);
	process.exit(1);
}
const say = (msg) => console.log(`${DRY ? "[dry run] " : ""}${msg}`);
const warn = (msg) => { problems.push(msg); console.log(`! ${msg}`); };

/** npm shims are .cmd files on Windows, which need a shell and quoted arguments. */
function run(cmd, args, opts = {}) {
	return spawnSync(cmd, WIN ? args.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)) : args, { encoding: "utf8", shell: WIN, ...opts });
}
const has = (cmd) => run(cmd, ["--version"]).status === 0;

function save(path, text) {
	const old = existsSync(path) ? readFileSync(path, "utf8") : null;
	if (old === text) return say(`up to date: ${path}`);
	say(`write: ${path}`);
	if (DRY) return;
	mkdirSync(dirname(path), { recursive: true });
	if (old !== null && !existsSync(`${path}.bak-brain`)) copyFileSync(path, `${path}.bak-brain`);
	writeFileSync(path, text);
}

/** Edit a JSON settings file; one we cannot parse is reported, never overwritten. */
function editJson(path, edit) {
	let data = {};
	if (existsSync(path)) {
		try {
			data = JSON.parse(readFileSync(path, "utf8") || "{}");
		} catch {
			return warn(`${path} is not plain JSON, skipped. Add the settings by hand (see README).`);
		}
	}
	edit(data);
	save(path, JSON.stringify(data, null, 2) + "\n");
}

/** Add a hook once, matched by the script it runs. */
function addHook(data, event, script, group) {
	const groups = ((data.hooks ??= {})[event] ??= []);
	if (groups.some((g) => g.hooks?.some((h) => h.command?.includes(script)))) return;
	groups.push(group);
}

const fill = (rel) => readFileSync(join(VAULT, "share", rel), "utf8").replaceAll("{{VAULT}}", VAULT);

/** Put our instructions between markers, so a re-run replaces instead of appending. */
function addInstructions(path) {
	const [start, end] = ["<!-- brain-starter:start -->", "<!-- brain-starter:end -->"];
	const block = `${start}\n${fill("instructions.md").trim()}\n${end}`;
	const old = existsSync(path) ? readFileSync(path, "utf8") : "";
	const a = old.indexOf(start);
	const b = old.indexOf(end);
	const text = a >= 0 && b > a
		? old.slice(0, a) + block + old.slice(b + end.length)
		: `${old.trimEnd()}${old.trim() ? "\n\n" : ""}${block}\n`;
	save(path, text);
}

/** Register the MCP server through the agent's own CLI. */
function addMcp(cli, addArgs) {
	const got = run(cli, ["mcp", "get", "om"]);
	if (got.status === 0) {
		if (`${got.stdout}${got.stderr}`.includes(OM)) return say(`already registered: om server in ${cli}`);
		return warn(`${cli} already has an "om" server that points elsewhere, left unchanged.`);
	}
	say(`register om server in ${cli}`);
	if (DRY) return;
	const r = run(cli, ["mcp", "add", ...addArgs, "om", "--", "node", OM]);
	if (r.status !== 0) warn(`${cli} mcp add failed: ${(r.stderr || r.stdout || "").trim().slice(0, 300)}`);
}

console.log(`Vault: ${VAULT}`);

const found = [];

if (has("claude")) {
	found.push("Claude Code");
	console.log("\n== Claude Code");
	const dir = join(HOME, ".claude");
	addMcp("claude", ["-s", "user"]);
	const python = has(PY);
	if (!python) warn(`${PY} not found: Claude memory sync was not installed.`);
	editJson(join(dir, "settings.json"), (d) => {
		addHook(d, "UserPromptSubmit", "recall-hook.ts", { hooks: [{ type: "command", command: RECALL, timeout: 5 }] });
		if (python) {
			addHook(d, "PostToolUse", "export-claude-memory.py", {
				matcher: "Write|Edit",
				hooks: [{ type: "command", command: `${PY} "${join(VAULT, ".scripts", "export-claude-memory.py")}" --hook`, timeout: 300, async: true }],
			});
			if (flags.has("--session-notes")) {
				addHook(d, "SessionEnd", "session-note.py", { hooks: [{ type: "command", command: `${PY} "${join(VAULT, ".scripts", "session-note.py")}"`, timeout: 30 }] });
			}
		}
	});
	save(join(dir, "skills", "obsidian-brain", "SKILL.md"), fill(join("obsidian-brain", "SKILL.md")));
	addInstructions(join(dir, "CLAUDE.md"));
}

if (has("codex")) {
	found.push("Codex CLI");
	console.log("\n== Codex CLI");
	addMcp("codex", []);
	addInstructions(join(HOME, ".codex", "AGENTS.md"));
}

if (has("gemini")) {
	found.push("Gemini CLI");
	console.log("\n== Gemini CLI");
	editJson(join(HOME, ".gemini", "settings.json"), (d) => {
		const servers = (d.mcpServers ??= {});
		if (servers.om && !servers.om.args?.includes(OM)) warn('Gemini already has an "om" server that points elsewhere, left unchanged.');
		else servers.om = { command: "node", args: [OM] };
		addHook(d, "BeforeAgent", "recall-hook.ts", { hooks: [{ type: "command", command: RECALL, timeout: 5000 }] });
	});
	addInstructions(join(HOME, ".gemini", "GEMINI.md"));
}

if (!flags.has("--no-qmd")) {
	console.log("\n== Search engine (QMD)");
	if (!has("qmd")) {
		say("install @tobilu/qmd with npm");
		if (!DRY && run("npm", ["install", "-g", "@tobilu/qmd"], { stdio: "inherit" }).status !== 0) {
			warn("QMD could not be installed. Run: npm install -g @tobilu/qmd, then run install.mjs again.");
		}
	}
	say("build the vault index (the first run downloads local models and can take several minutes)");
	if (!DRY && has("qmd")) {
		const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--experimental-strip-types", join(".scripts", "qmd-bootstrap.ts")], { cwd: VAULT, stdio: "inherit" });
		if (r.status !== 0) warn("Building the index failed; search will not work yet. See the messages above.");
	}
}

console.log(`\nConnected: ${found.join(", ") || "no supported agent found"}`);
console.log("Other agents with MCP support: add this to their MCP configuration, and copy share/instructions.md into their instruction file (replace {{VAULT}} with the vault path).");
console.log(JSON.stringify({ mcpServers: { om: { command: "node", args: [OM] } } }, null, 2));
if (problems.length) {
	console.log(`\nNeeds attention:\n- ${problems.join("\n- ")}`);
	process.exitCode = 1;
}
