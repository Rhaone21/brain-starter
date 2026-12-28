/**
 * Per-prompt recall: which vault notes look like prior work on what the user
 * just asked, ranked precision-first.
 *
 * Reads qmd's own FTS5 table (`documents_fts`, porter unicode61) directly
 * instead of shelling out to `qmd search`: the CLI ANDs every word, so a
 * natural-language prompt ("tolong benerin invoicer yang crash") matches
 * nothing, and FTS5 OR syntax is not reachable through it. Direct reads take
 * well under 5 ms and need no index of our own — qmd keeps this one fresh.
 *
 * Ranking is IDF-weighted concept coverage, not raw BM25: a note must carry
 * the RARE words of the prompt, not just many common ones. BM25 (field
 * weighted path > title > body) only breaks ties. No hit beats a wrong hit.
 */

import type { DatabaseSync } from "node:sqlite";

/** Words that carry no topic, English plus Indonesian (formal and casual). */
const STOPWORDS = new Set(
	(
		"the and for with that this from what when where which who why how are was were will would could should " +
		"can not but you your yours our ours they them their have has had into onto about just like make made " +
		"please help need want use using used get got let lets also then than there here been being does did done " +
		"its it's all any some more most very much such only own same other each few both again further once " +
		"yang dan atau ini itu ada aja saja juga dong deh sih kok nih tuh yah ya gak ga nggak engga enggak tidak " +
		"bukan belum sudah udah udh lagi masih bisa mau ingin pengen tolong coba cobain bikin buat buatin bantu " +
		"kamu lu lo elo gue gw aku saya kita kami mereka dia klo kalo kalau kalu gimana bagaimana kenapa mengapa " +
		"apa apakah dimana mana kapan siapa dari dengan untuk pada oleh tapi tetapi karena jadi biar supaya agar " +
		"sama dalam akan harus perlu biasa banget sekali terus trus abis habis dulu nanti sekarang tadi kemudian " +
		"baru cuma hanya semua setiap tiap jangan boleh ok oke okay sip lanjut gas mantap thanks makasih terima kasih " +
		"pas benerin ganti kayak kaya gitu gini hari kabar halo hai tau tahu liat lihat cek kasih"
	).split(/\s+/),
);

/** Hard caps: what is read, what is considered, what is injected. */
export const MAX_TERMS = 12;
export const MAX_CANDIDATES = 15;
export const MAX_HITS = 3;
export const BUDGET_CHARS = 1400;
/**
 * The gate, both halves required. EVIDENCE: summed IDF of the prompt terms one
 * block carries; 7 is roughly two terms that each appear in under ~4% of notes,
 * so one shared word, however rare, is never enough. COVERAGE: the share of
 * the prompt's term weight that block carries, so a long prompt cannot win on
 * two incidental words. Coverage is deliberately low: a prompt names the old
 * subject AND the new problem, and only the subject is in the vault.
 */
export const MIN_EVIDENCE = 7;
export const MIN_COVERAGE = 0.3;
/**
 * The one exception to the gate: a term found in at most this share of notes
 * that is also in a note's path or title names that note's subject
 * ("notekeeper" and notekeeperx-runbook.md). A rare name in a filename is the
 * strongest signal the vault has, so one such term is enough. A share, not a
 * count: a project name is also mentioned in the hub notes that index it.
 */
export const ENTITY_MAX_SHARE = 0.03;
/** A term in more than this share of notes says nothing about any of them. */
const MAX_DF_SHARE = 0.25;

/**
 * Topic words of a prompt, in first-seen order. Split the way unicode61 does
 * (letters and digits; `_`, `-` and `.` separate), lowercased, stopwords and
 * words under 3 characters dropped.
 */
export function extractTerms(prompt: string, cap = 200): string[] {
	const seen = new Set<string>();
	for (const m of prompt.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
		const t = m[0];
		if (t.length < 3 || STOPWORDS.has(t) || /^\d+$/.test(t) && t.length < 4) continue;
		seen.add(t);
		if (seen.size >= cap) break;
	}
	return [...seen];
}

/** Terms at least this long also match as a prefix ("notekeeper" finds "notekeeperx"). */
const PREFIX_MIN = 5;

/** Quote one term for an FTS5 MATCH expression, as a prefix when long enough. */
const ftsTerm = (t: string): string => `"${t.replace(/"/g, '""')}"${t.length >= PREFIX_MIN ? "*" : ""}`;

export interface RecallHit {
	/** Vault-relative path, as qmd stores it. */
	readonly path: string;
	readonly title: string;
	/** Heading of the best-matching block, null for frontmatter or preamble. */
	readonly heading: string | null;
	/** Summed IDF of the prompt terms the best block carries. */
	readonly evidence: number;
	/** Share of the prompt's term weight the best block carries, 0..1. */
	readonly coverage: number;
	readonly matched: number;
}

export interface RankResult {
	readonly terms: readonly string[];
	readonly hits: readonly RecallHit[];
}

/**
 * Rank notes for a prompt against qmd's FTS5 table. `allow` decides scope per
 * vault-relative path; out-of-scope notes are dropped before the cut.
 */
export function rankNotes(
	db: DatabaseSync,
	prompt: string,
	allow: (path: string) => boolean,
): RankResult {
	const all = extractTerms(prompt);
	if (all.length === 0) return { terms: [], hits: [] };

	const total = Number((db.prepare("SELECT count(*) AS n FROM documents_fts").get() as { n: number }).n);
	if (!total) return { terms: [], hits: [] };

	const dfStmt = db.prepare("SELECT count(*) AS n FROM documents_fts WHERE documents_fts MATCH ?");
	const weighted = all
		.map((t) => ({ t, df: Number((dfStmt.get(ftsTerm(t)) as { n: number }).n) }))
		.filter(({ df }) => df > 0 && df / total <= MAX_DF_SHARE)
		.map(({ t, df }) => ({ t, w: Math.log(total / df), rare: df <= Math.max(3, total * ENTITY_MAX_SHARE) }))
		.sort((a, b) => b.w - a.w)
		.slice(0, MAX_TERMS);
	if (weighted.length === 0) return { terms: [], hits: [] };
	const terms = weighted.map((x) => x.t);
	const weightSum = weighted.reduce((s, x) => s + x.w, 0);

	const candidates = db
		.prepare(
			`SELECT f.rowid AS id, d.path AS path, d.title AS title, bm25(documents_fts, 3.0, 2.0, 1.0) AS bm
			 FROM documents_fts f JOIN documents d ON d.id = f.rowid
			 WHERE documents_fts MATCH ? AND d.active = 1
			 ORDER BY bm LIMIT ${MAX_CANDIDATES * 3}`,
		)
		.all(terms.map(ftsTerm).join(" OR ")) as { id: number; path: string; title: string; bm: number }[];
	const inScope = candidates.filter((c) => allow(c.path)).slice(0, MAX_CANDIDATES);
	if (inScope.length === 0) return { terms, hits: [] };

	// Coverage is scored per block, not per file: a long hub note carries every
	// word somewhere, and only a block that carries them TOGETHER is about the
	// prompt. Path and title count toward every block of their note.
	const bodyStmt = db.prepare("SELECT body FROM documents_fts WHERE rowid = ?");
	const termStems = weighted.map((x) => ({ s: stem(x.t), w: x.w, rare: x.rare, prefix: x.t.length >= PREFIX_MIN }));
	const carries = (have: Set<string>, t: { s: string; prefix: boolean }): boolean =>
		have.has(t.s) || (t.prefix && [...have].some((w) => w.startsWith(t.s)));
	const hits = inScope
		.map((c, rank) => {
			const body = String((bodyStmt.get(c.id) as { body?: unknown } | undefined)?.body ?? "");
			const head = stems(`${c.path} ${c.title}`);
			let best = { w: 0, n: 0, heading: null as string | null };
			for (const b of blocks(body)) {
				const have = stems(b.text);
				let w = 0;
				let n = 0;
				for (const t of termStems) {
					if (carries(have, t) || carries(head, t)) {
						w += t.w;
						n++;
					}
				}
				if (w > best.w) best = { w, n, heading: b.heading };
			}
			const entity = termStems.some((t) => t.rare && carries(head, t));
			return { path: c.path, title: c.title, heading: best.heading, evidence: best.w, coverage: best.w / weightSum, matched: best.n, entity, rank };
		})
		.filter((h) => h.entity || (h.matched >= 2 && h.evidence >= MIN_EVIDENCE && h.coverage >= MIN_COVERAGE))
		.sort((a, b) => b.evidence - a.evidence || a.rank - b.rank)
		.slice(0, MAX_HITS)
		.map(({ rank: _rank, entity: _entity, ...h }) => h);
	return { terms, hits };
}

/** Folder names too generic to identify a project. */
const GENERIC_PROJECTS = new Set(
	"src app apps api web www site test tests tmp temp code dev work project projects repo repos desktop documents downloads home main default workspace".split(" "),
);

/**
 * Notes about the calling repo itself: those whose path contains the repo's
 * folder name as a slug ("photo-tool", "invoice-app"). Captures are filed under
 * dated slug filenames, so this finds a project's history whatever the prompt
 * says. Newest first; generic folder names never match.
 */
export function projectNotes(
	db: DatabaseSync,
	project: string | null,
	allow: (path: string) => boolean,
	limit = MAX_HITS,
): RecallHit[] {
	const slug = (project ?? "").toLowerCase().trim().replace(/[\s_]+/g, "-");
	if (slug.length < 4 || GENERIC_PROJECTS.has(slug)) return [];
	const rows = db
		.prepare(
			`SELECT path, title FROM documents
			 WHERE active = 1 AND replace(replace(lower(path), ' ', '-'), '_', '-') LIKE ? ESCAPE '\\'
			 ORDER BY modified_at DESC LIMIT 50`,
		)
		.all(`%${slug.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) as { path: string; title: string }[];
	return rows
		.filter((r) => allow(r.path))
		.slice(0, limit)
		.map((r) => ({ path: r.path, title: r.title, heading: null, evidence: 0, coverage: 0, matched: 0 }));
}

/**
 * A light suffix stripper, applied to both prompt terms and note words so they
 * meet halfway. Not porter: it only has to make "crashes"/"crash" and
 * "rilisnya"/"rilis" agree, and it must never merge two identifiers.
 */
export function stem(word: string): string {
	const w = word.toLowerCase();
	if (w.length <= 4) return w;
	return w.replace(/(nya|lah|kah|kan|ing|ed|es|s)$/, "") || w;
}

const stems = (text: string): Set<string> =>
	new Set([...text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].map((m) => stem(m[0])));

/** Largest block, in characters, before a section is split on blank lines. */
const BLOCK_CHARS = 1200;

/**
 * A note's body as blocks: one per heading section, a long section cut at
 * paragraph boundaries into windows of at most BLOCK_CHARS, and every
 * top-level bullet its own block — in a hub note like brain/Patterns.md each
 * bullet is a separate entry, and a window of them would mix topics. A bullet
 * block is labelled with its bold lead-in when it has one. Frontmatter is one
 * block of its own (its description is the note's best summary).
 */
export function blocks(body: string): { heading: string | null; text: string }[] {
	const out: { heading: string | null; text: string }[] = [];
	let heading: string | null = null;
	let window = "";
	let bullet: { label: string | null; text: string } | null = null;
	const flush = () => {
		if (window.trim()) out.push({ heading, text: window });
		window = "";
	};
	const endBullet = () => {
		if (bullet) out.push({ heading: bullet.label ?? heading, text: bullet.text });
		bullet = null;
	};
	const fm = /^---\n[\s\S]*?\n---\n/.exec(body);
	if (fm) out.push({ heading: null, text: fm[0] });
	for (const line of (fm ? body.slice(fm[0].length) : body).split("\n")) {
		const h = /^#{1,6}\s+(.+)$/.exec(line);
		if (h) {
			endBullet();
			flush();
			heading = h[1]!.trim();
			continue;
		}
		const b = /^[-*+]\s+(.*)$/.exec(line);
		if (b) {
			endBullet();
			flush();
			const bold = /^\*\*(.+?)\*\*/.exec(b[1]!);
			bullet = { label: bold ? bold[1]!.replace(/[.:]$/, "").trim() : null, text: line + "\n" };
			continue;
		}
		if (bullet && (/^\s+\S/.test(line) || line.trim() === "")) {
			bullet.text += line + "\n";
			continue;
		}
		endBullet();
		if (line.trim() === "" && window.length > BLOCK_CHARS) flush();
		window += line + "\n";
	}
	endBullet();
	flush();
	return out;
}

/** Strip anything shaped like a credential before it reaches a model. */
export function scrubSecrets(s: string): string {
	return s
		.replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/g, "[secret]")
		.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[secret]")
		.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[secret]")
		.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[secret]")
		.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, "Bearer [secret]")
		.replace(/\b[0-9a-f]{32,}\b/gi, "[secret]");
}

/**
 * The injected block: pointers, not content. Each line is a path the session
 * can open, plus the note's own one-line description so it can judge fit
 * without opening it.
 */
export function formatRecall(
	vaultRoot: string,
	hits: readonly { path: string; heading: string | null; description: string | null }[],
	budget = BUDGET_CHARS,
): string {
	if (hits.length === 0) return "";
	const head =
		`Vault recall: notes that look like prior work on this prompt (vault: ${vaultRoot}). ` +
		"If the task matches, read the note before guessing or re-deriving. " +
		"If none fits and you work it out, record the finding in the vault afterwards.";
	let out = head;
	for (const h of hits) {
		const desc = h.description ? ` — ${scrubSecrets(h.description).replace(/\s+/g, " ").slice(0, 220)}` : "";
		const where = h.heading ? `${h.path} § ${scrubSecrets(h.heading).slice(0, 80)}` : h.path;
		const line = `\n- ${where}${desc}`;
		if (out.length + line.length > budget) break;
		out += line;
	}
	return out === head ? "" : out;
}
