/**
 * Tests for lib/prompt-recall.ts: term extraction, blocks, the precision gate
 * against an in-memory copy of qmd's FTS5 schema, scrubbing and formatting.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { blocks, extractTerms, formatRecall, projectNotes, rankNotes, scrubSecrets, stem } from "../lib/prompt-recall.ts";

function vault(notes: Record<string, string>): DatabaseSync {
	const db = new DatabaseSync(":memory:");
	db.exec(`CREATE TABLE documents (id INTEGER PRIMARY KEY, collection TEXT, path TEXT, title TEXT, active INTEGER, modified_at TEXT);
		CREATE VIRTUAL TABLE documents_fts USING fts5(filepath, title, body, tokenize='porter unicode61');`);
	const doc = db.prepare("INSERT INTO documents (id, collection, path, title, active, modified_at) VALUES (?, 'v', ?, ?, 1, ?)");
	const fts = db.prepare("INSERT INTO documents_fts (rowid, filepath, title, body) VALUES (?, ?, ?, ?)");
	let id = 0;
	for (const [path, body] of Object.entries(notes)) {
		id++;
		const title = path.split("/").pop()!.replace(/\.md$/, "");
		doc.run(id, path, title, `2026-01-${String(id).padStart(2, "0")}`);
		fts.run(id, `v/${path}`, title, body);
	}
	// Filler, so ordinary words are common and IDF means something.
	for (let i = 0; i < 60; i++) {
		id++;
		doc.run(id, `filler/${i}.md`, `filler ${i}`, "2025-01-01");
		fts.run(id, `v/filler/${i}.md`, `filler ${i}`, "app update windows fix bug notes general work api login state");
	}
	return db;
}

const all = () => true;

describe("extractTerms", () => {
	test("drops Indonesian and English stopwords and short words", () => {
		assert.deepEqual(extractTerms("tolong benerin invoicer yang crash pas startup"), ["invoicer", "crash", "startup"]);
		assert.deepEqual(extractTerms("apa kabar hari ini, ok lanjut"), []);
	});
	test("splits identifiers like the unicode61 tokenizer", () => {
		assert.deepEqual(extractTerms("VK_ICD_FILENAMES"), ["icd", "filenames"]);
	});
});

describe("stem", () => {
	test("meets plural and Indonesian suffixes halfway", () => {
		assert.equal(stem("crashes"), stem("crash"));
		assert.equal(stem("rilisnya"), "rilis");
		assert.equal(stem("api"), "api");
	});
});

describe("blocks", () => {
	test("frontmatter, headings and each top-level bullet are separate blocks", () => {
		const b = blocks("---\ndescription: x\n---\n# Hub\n\nIntro.\n\n- **First entry.** about alpha\n  more alpha\n- **Second.** beta\n\n## Detail\n\nbody");
		assert.deepEqual(
			b.map((x) => x.heading),
			[null, "Hub", "First entry", "Second", "Detail"],
		);
		assert.match(b[2]!.text, /more alpha/);
	});
});

describe("rankNotes", () => {
	const db = vault({
		"brain/claude-memory/invoicer-rust.md": "---\ndescription: Invoicer rewritten in Rust, native menubar\n---\nbody",
		"reference/harvest-cheat.md": "# Harvest Life save inject\n\nSave editing on android needs root.",
		"brain/Patterns.md": "# Patterns\n\n- **Harvest trick.** unrelated\n- **Android dumps.** uiautomator\n- **Save files.** keep backups",
		"brain/notekeeperx-runbook.md": "Runbook for the reader app: update, backup, restore.",
	});

	test("hits a note carrying the rare words together", () => {
		const r = rankNotes(db, "invoicer menubar crash on startup", all);
		assert.equal(r.hits[0]?.path, "brain/claude-memory/invoicer-rust.md");
	});

	test("a hub whose words are spread over separate bullets does not hit", () => {
		const r = rankNotes(db, "harvest life save editing di android", all);
		assert.deepEqual(r.hits.map((h) => h.path), ["reference/harvest-cheat.md"]);
	});

	test("a rare name in a filename is enough on its own, by prefix", () => {
		const r = rankNotes(db, "notekeeper extension ga muncul", all);
		assert.deepEqual(r.hits.map((h) => h.path), ["brain/notekeeperx-runbook.md"]);
	});

	test("common words alone never hit", () => {
		assert.deepEqual(rankNotes(db, "fix the login bug in the api", all).hits, []);
	});

	test("scope is applied before the cut", () => {
		const r = rankNotes(db, "invoicer menubar", (p) => !p.startsWith("brain/"));
		assert.deepEqual(r.hits, []);
	});
});

describe("projectNotes", () => {
	const db = vault({
		"inbox/2026-11-19-photo-tool-first.md": "first",
		"inbox/2026-12-04-photo-tool-second.md": "second",
		"inbox/2026-12-03-video-studio-setup.md": "video",
	});
	test("finds the repo's own notes by folder slug, newest first", () => {
		assert.deepEqual(
			projectNotes(db, "photo-tool", all).map((h) => h.path),
			["inbox/2026-12-04-photo-tool-second.md", "inbox/2026-11-19-photo-tool-first.md"],
		);
		assert.deepEqual(projectNotes(db, "VIDEO STUDIO", all).map((h) => h.path), ["inbox/2026-12-03-video-studio-setup.md"]);
	});
	test("generic, short and absent names match nothing", () => {
		assert.deepEqual(projectNotes(db, "src", all), []);
		assert.deepEqual(projectNotes(db, "bg", all), []);
		assert.deepEqual(projectNotes(db, null, all), []);
	});
	test("scope still applies", () => {
		assert.deepEqual(projectNotes(db, "photo-tool", (p) => !p.startsWith("inbox/")), []);
	});
});

describe("scrubSecrets and formatRecall", () => {
	test("credentials are replaced", () => {
		const s = scrubSecrets("key ghp_abcdefghijklmnopqrstuvwxyz1234 and Bearer abcdefghijklmnopqrstu");
		assert.doesNotMatch(s, /ghp_|abcdefghijklmnopqrstu/);
	});
	test("formats pointers within the budget, empty when nothing fits", () => {
		const hits = [{ path: "a.md", heading: "Sec", description: "desc" }];
		assert.match(formatRecall("/v", hits), /\n- a\.md § Sec — desc$/);
		assert.equal(formatRecall("/v", []), "");
		assert.equal(formatRecall("/v", hits, 10), "");
	});
});
