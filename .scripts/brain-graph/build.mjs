#!/usr/bin/env node
/**
 * Build a single-file, offline HTML view of the vault graph.
 *
 *   node .scripts/brain-graph/build.mjs            # write brain-graph.html
 *   node .scripts/brain-graph/build.mjs --watch    # rebuild on every vault save
 *   node .scripts/brain-graph/build.mjs --out /tmp/x.html
 *
 * Reads every .md and .base note outside the hidden/tooling folders, honours
 * .obsidian/app.json's userIgnoreFilters (the same files Obsidian hides), and
 * inlines the whole vault into the page so it opens with no server, no
 * network, and no dependencies.
 */

import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync, statSync, watch } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKIP_DIRS = new Set([
	".git", ".obsidian", ".claude", ".claude-plugin", ".scripts", ".github",
	".shardmind", ".codex", ".gemini", "node_modules", ".trash", ".qmd",
]);
const NOTE_EXT = /\.(md|base)$/i;

const findRoot = (start) => {
	let dir = start;
	for (;;) {
		try {
			if (statSync(join(dir, "vault-manifest.json")).isFile()) return dir;
		} catch { /* keep walking */ }
		const up = dirname(dir);
		if (up === dir) return start;
		dir = up;
	}
};

const walk = (root, dir, out, filters) => {
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return out;
	}
	for (const entry of entries) {
		const abs = join(dir, entry.name);
		const rel = relative(root, abs).split(sep).join("/");
		if (entry.isDirectory()) {
			if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
			walk(root, abs, out, filters);
			continue;
		}
		if (!entry.isFile() || !NOTE_EXT.test(entry.name)) continue;
		if (filters.some((f) => rel === f || rel.startsWith(f.replace(/\/?$/, "/")))) continue;
		out.push(rel);
	}
	return out;
};

/** Obsidian's "excluded files" list, so the graph matches what Obsidian shows. */
const readIgnoreFilters = (root) => {
	try {
		const app = JSON.parse(readFileSync(join(root, ".obsidian", "app.json"), "utf8"));
		const list = app.userIgnoreFilters;
		return Array.isArray(list) ? list.filter((v) => typeof v === "string") : [];
	} catch {
		return [];
	}
};

const unquote = (raw) => {
	const v = raw.trim();
	if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
		return v.slice(1, -1);
	}
	return v;
};

/** Small YAML subset: scalars, inline arrays, and block lists of scalars. */
const parseFrontmatter = (text) => {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
	if (!match) return { data: {}, body: text };
	const data = {};
	let key = null;
	for (const line of match[1].split(/\r?\n/)) {
		const listItem = /^\s*-\s+(.*)$/.exec(line);
		if (listItem && key) {
			if (!Array.isArray(data[key])) data[key] = data[key] ? [data[key]] : [];
			data[key].push(unquote(listItem[1]));
			continue;
		}
		const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
		if (!pair) continue;
		key = pair[1];
		const rest = pair[2].trim();
		if (!rest) {
			data[key] = [];
			continue;
		}
		if (rest.startsWith("[") && rest.endsWith("]")) {
			data[key] = rest
				.slice(1, -1)
				.split(",")
				.map((v) => unquote(v))
				.filter(Boolean);
		} else {
			data[key] = unquote(rest);
		}
	}
	return { data, body: text.slice(match[0].length) };
};

const asList = (value) => {
	if (Array.isArray(value)) return value.filter((v) => typeof v === "string");
	if (typeof value === "string" && value.trim()) return value.split(/[,\s]+/).filter(Boolean);
	return [];
};

const collectLinks = (body) => {
	const links = [];
	const re = /(!?)\[\[([^\]|#]+)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g;
	for (const m of body.matchAll(re)) {
		links.push({
			target: m[2].trim(),
			heading: (m[3] || "").trim(),
			label: (m[4] || "").trim(),
			embed: m[1] === "!",
		});
	}
	return links;
};

const resolveId = (raw, byName, byPath) => {
	const target = raw.replace(/\.(md|base)$/i, "").trim();
	const lowered = target.toLowerCase();
	if (byPath.has(lowered)) return byPath.get(lowered);
	const base = target.split("/").pop().toLowerCase();
	const hits = byName.get(base);
	if (!hits) return null;
	if (hits.length === 1) return hits[0];
	// Obsidian resolves a bare name to the shallowest note of that name, and
	// prefers a real note over a Base view when the depth ties.
	const rank = (id) => (/\.md$/i.test(id) ? 0 : 1);
	return hits
		.slice()
		.sort((a, b) => a.split("/").length - b.split("/").length || rank(a) - rank(b))[0];
};

export function build({ root, uiJs, uiCss }) {
	const filters = readIgnoreFilters(root);
	const files = walk(root, root, [], filters).sort();
	const notes = new Map();

	for (const rel of files) {
		const abs = join(root, rel);
		let raw = "";
		try {
			raw = readFileSync(abs, "utf8");
		} catch {
			continue;
		}
		let mtime = 0;
		try {
			mtime = Math.round(statSync(abs).mtimeMs / 1000);
		} catch { /* keep 0 */ }
		if (/\.base$/i.test(rel)) {
			notes.set(rel, { id: rel, path: rel, kind: "base", raw, body: raw, fm: {}, mtime });
			continue;
		}
		const { data, body } = parseFrontmatter(raw);
		notes.set(rel, { id: rel, path: rel, kind: "md", raw, body, fm: data, mtime });
	}

	const byName = new Map();
	const byPath = new Map();
	for (const id of notes.keys()) {
		const noExt = id.replace(/\.(md|base)$/i, "");
		const key = noExt.split("/").pop().toLowerCase();
		if (!byName.has(key)) byName.set(key, []);
		byName.get(key).push(id);
		byPath.set(noExt.toLowerCase(), id);
		for (const alias of asList(notes.get(id).fm.aliases || notes.get(id).fm.alias)) {
			const k = alias.toLowerCase();
			if (!byName.has(k)) byName.set(k, []);
			byName.get(k).push(id);
		}
	}

	const nodes = new Map();
	for (const note of notes.values()) {
		const fm = note.fm || {};
		const name = note.id.split("/").pop().replace(/\.(md|base)$/i, "");
		const folder = note.id.includes("/") ? note.id.split("/")[0] : "root";
		const links = note.kind === "md" ? collectLinks(note.body) : [];
		const out = [];
		for (const link of links) {
			const target = resolveId(link.target, byName, byPath);
			if (!target || target === note.id) continue;
			out.push(target);
		}
		nodes.set(note.id, {
			id: note.id,
			name,
			path: note.id,
			folder,
			kind: note.kind,
			tags: asList(fm.tags),
			desc: typeof fm.description === "string" ? fm.description : "",
			date: typeof fm.date === "string" ? fm.date : "",
			status: typeof fm.status === "string" ? fm.status : "",
			mtime: note.mtime,
			out: [...new Set(out)],
		});
	}

	const links = [];
	for (const node of nodes.values()) {
		for (const target of new Set(node.out)) {
			if (!nodes.has(target)) continue;
			links.push([node.id, target]);
		}
	}

	const degree = new Map();
	for (const [a, b] of links) {
		degree.set(a, (degree.get(a) || 0) + 1);
		degree.set(b, (degree.get(b) || 0) + 1);
	}

	const payload = {
		generated: new Date().toISOString(),
		title: root.split(sep).pop(),
		nodes: [...nodes.values()].map(({ out, ...node }) => ({
			...node,
			degree: degree.get(node.id) || 0,
		})),
		links,
		folders: [...new Set([...nodes.values()].map((n) => n.folder))].sort(),
		notes: Object.fromEntries(
			[...notes.values()].map((note) => [
				note.id,
				{ id: note.id, kind: note.kind, body: note.body, fm: note.fm, mtime: note.mtime },
			]),
		),
	};

	const json = JSON.stringify(payload).replace(/</g, "\\u003c");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${payload.title} — Brain Graph</title>
<style>${uiCss}</style>
</head>
<body>
<canvas id="graph"></canvas>
<header id="topbar">
  <div class="brand">${payload.title}<span class="sub">brain graph</span></div>
  <div class="search">
    <input id="search" type="search" placeholder="Search notes  /" autocomplete="off" spellcheck="false">
    <ul id="suggest" hidden></ul>
  </div>
  <div class="spacer"></div>
  <div class="buttons">
    <button id="fit" title="Fit to screen">Fit</button>
    <button id="labels" title="Toggle labels" class="on">Labels</button>
    <button id="freeze" title="Pause layout">Pause</button>
  </div>
</header>
<aside id="legend"></aside>
<aside id="panel" hidden>
  <div class="panel-head">
    <div class="ph-title"></div>
    <div class="ph-actions">
      <a class="open-obsidian" title="Open in Obsidian">Obsidian</a>
      <button class="close" title="Close (Esc)">&times;</button>
    </div>
  </div>
  <div class="panel-body"></div>
</aside>
<div id="hud"></div>
<script id="vault-data" type="application/json">${json}</script>
<script>${uiJs}</script>
</body>
</html>
`;
}

const parseArgs = (argv) => {
	const args = { watch: false, stale: false, open: false, out: null, root: null };
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--watch") args.watch = true;
		else if (arg === "--if-stale") args.stale = true;
		else if (arg === "--open") args.open = true;
		else if (arg === "--out") args.out = argv[++i];
		else if (arg === "--root") args.root = argv[++i];
	}
	return args;
};

/** True when any note or UI file is newer than the built page. */
const isStale = (root, out) => {
	let built = 0;
	try {
		built = statSync(out).mtimeMs;
	} catch {
		return true;
	}
	const files = walk(root, root, [], readIgnoreFilters(root));
	for (const rel of files) {
		try {
			if (statSync(join(root, rel)).mtimeMs > built) return true;
		} catch { /* vanished mid-walk */ }
	}
	for (const file of ["ui.js", "ui.css", "build.mjs"]) {
		if (statSync(join(HERE, file)).mtimeMs > built) return true;
	}
	return false;
};

const openPage = (file) => {
	const [cmd, args] =
		process.platform === "darwin" ? ["open", [file]]
		: process.platform === "win32" ? ["explorer", [file]]
		: ["xdg-open", [file]];
	spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true }).on("error", () => console.log(`[brain-graph] open ${file}`)).unref();
};

const main = () => {
	const args = parseArgs(process.argv.slice(2));
	const root = findRoot(args.root || process.cwd());
	const out = args.out || join(root, "brain-graph.html");
	const uiJs = readFileSync(join(HERE, "ui.js"), "utf8");
	const uiCss = readFileSync(join(HERE, "ui.css"), "utf8");

	if (args.stale && !isStale(root, out)) {
		console.log("[brain-graph] up to date");
		if (args.open) openPage(out);
		return;
	}

	const emit = () => {
		const html = build({ root, uiJs, uiCss });
		writeFileSync(out, html);
		const kb = Math.round(Buffer.byteLength(html) / 1024);
		console.log(`[brain-graph] ${new Date().toLocaleTimeString()} → ${out} (${kb} KB)`);
	};

	emit();
	if (args.open) openPage(out);
	if (!args.watch) return;

	let timer = null;
	const schedule = () => {
		clearTimeout(timer);
		timer = setTimeout(emit, 400);
	};
	const ignored = (rel) => rel === null || SKIP_DIRS.has(rel.split(sep)[0]) || rel === "brain-graph.html";
	watch(root, { recursive: true }, (_event, filename) => {
		if (ignored(filename)) return;
		schedule();
	});
	console.log("[brain-graph] watching for changes (Ctrl+C to stop)");
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
