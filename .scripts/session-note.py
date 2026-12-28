#!/usr/bin/env python3
"""Write one note per agent session into the Obsidian vault.

Called from a SessionEnd hook. Reads the hook payload on stdin, parses the
session transcript, and files a point-in-time note under memories/YYYY/MM/
plus a one-line entry in brain/Session Log.md so the note is reachable.

Always exits 0: a note that fails to write must never fail the session exit.
"""

import json
import os
import re
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

VAULT = Path(os.environ.get("OM_VAULT") or Path(__file__).resolve().parent.parent)
# Sessions shorter than this many real prompts are noise, not work worth filing.
MIN_PROMPTS = 2
MAX_PROMPT_CHARS = 300
MAX_TITLE_CHARS = 80
# The topic in the filename. Short on purpose: the graph view labels every node
# with its filename, so a long stem is a label nobody can read.
MAX_SLUG_CHARS = 44
RECAP = re.compile(r"^This session is being continued from a previous conversation", re.I)
# Windows refuses these as filename stems; a synced vault gets a corrupt file
# rather than an error, so they are rewritten instead of rejected.
WINDOWS_RESERVED = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", re.I)


def read_payload():
    try:
        raw = sys.stdin.read()
        return json.loads(raw) if raw.strip() else {}
    except Exception:
        return {}


def flat(text):
    return re.sub(r"\s+", " ", text or "").strip()


def clip(text, limit):
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "\u2026"


def parse_transcript(path):
    prompts, replies, files = [], [], []
    first_ts = None
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                try:
                    row = json.loads(line)
                except Exception:
                    continue
                if first_ts is None and isinstance(row.get("timestamp"), str):
                    first_ts = row["timestamp"]
                kind = row.get("type")
                msg = row.get("message") or {}
                content = msg.get("content")
                if kind == "user" and not row.get("isMeta"):
                    if isinstance(content, str):
                        text = flat(content)
                    elif isinstance(content, list):
                        text = flat(" ".join(
                            part.get("text", "")
                            for part in content
                            if isinstance(part, dict) and part.get("type") == "text"
                        ))
                    else:
                        text = ""
                    # Injected context arrives as user turns starting with "<";
                    # the compaction recap arrives as a user turn too.
                    if text and not text.startswith("<") and not RECAP.search(text) and text not in prompts:
                        prompts.append(text)
                elif kind == "assistant" and isinstance(content, list):
                    for part in content:
                        if not isinstance(part, dict):
                            continue
                        if part.get("type") == "text" and flat(part.get("text")):
                            replies.append(flat(part["text"]))
                        elif part.get("type") == "tool_use":
                            name = part.get("name")
                            if name in ("Edit", "Write", "NotebookEdit", "MultiEdit"):
                                fp = (part.get("input") or {}).get("file_path")
                                if isinstance(fp, str) and fp not in files:
                                    files.append(fp)
    except OSError:
        return prompts, replies, files, first_ts
    return prompts, replies, files, first_ts


def q(text, limit=None):
    """YAML single-quoted scalar: the only quoting caller text survives."""
    value = flat(text)
    if limit:
        value = clip(value, limit)
    return "'" + value.replace("'", "''") + "'"


def slug(text):
    """Filename-safe topic, Obsidian-safe and cut on a word boundary.

    Mirrors the vault's own `memory-write.ts` slugify so both writers produce
    the same shape. Three things it must get right, each of which the previous
    version got wrong:

    - Truncate FIRST, then strip the separator. Stripping before the cut is how
      stems ended in a bare hyphen (`...rapikan-catatan-`).
    - Replace removed punctuation with a space, never delete it, or
      `https://github.com/x` collapses into `httpsgithubcomx`.
    - Fold accents through NFKD, so a non-latin title still yields a stem.

    `#`, `[`, `]` and `|` go because they terminate a wikilink target: a
    filename keeping them resolves a link somewhere else without ever erroring.
    """
    out = unicodedata.normalize("NFKD", str(text))
    # Latin combining marks only. Stripping every combining mark corrupts rather
    # than folds: NFKD splits Japanese handakuten off its base, so a blanket
    # strip turns `\u30ec\u30dd\u30fc\u30c8` into `\u30ec\u30db\u30fc\u30c8`.
    out = re.sub(r"[\u0300-\u036f]", "", out)
    out = re.sub(r'[<>:"|?*\x00-\x1f]', " ", out)
    out = re.sub(r"[/\\]", " ", out)
    out = re.sub(r"[\[\]#`]", " ", out)
    out = re.sub(r"\.{2,}", " ", out)
    out = re.sub(r"\s+", " ", out).strip()
    if len(out) > MAX_SLUG_CHARS:
        out = out[:MAX_SLUG_CHARS]
        cut = out.rfind(" ")
        if cut > MAX_SLUG_CHARS * 0.6:
            out = out[:cut]
        out = out.strip()
    # NTFS silently drops trailing dots and spaces, giving a different file than
    # the one planned -- fold them so path and reality agree.
    out = re.sub(r"[. ]+$", "", out)
    if WINDOWS_RESERVED.match(out):
        out = "_" + out
    # Recompose: NFKD above left every surviving mark detached, so a CJK or
    # Hangul stem would be byte-different from the same text typed in a link.
    return unicodedata.normalize("NFC", out) or "session"


def already_filed(note_dir, session_id):
    """True when this session already has a note.

    The stem no longer carries the session id, so a second SessionEnd for one
    session would otherwise file a `(2)` duplicate rather than overwrite.
    """
    for existing in note_dir.glob("*.md"):
        try:
            head = existing.read_text(encoding="utf-8", errors="replace")[:2000]
        except OSError:
            continue
        if re.search(rf"^session: {re.escape(session_id)}$", head, re.M):
            return existing
    return None


def claim(note_dir, stem):
    """First free `<stem>.md`, then `<stem> (2).md`, and so on."""
    for n in range(1, 50):
        candidate = note_dir / (f"{stem}.md" if n == 1 else f"{stem} ({n}).md")
        if not candidate.exists():
            return candidate
    return note_dir / f"{stem} ({os.getpid()}).md"


def main():
    payload = read_payload()
    transcript = payload.get("transcript_path") or ""
    session_id = payload.get("session_id") or "unknown"
    cwd = payload.get("cwd") or ""
    if not transcript or not Path(transcript).is_file():
        return 0

    prompts, replies, files, first_ts = parse_transcript(transcript)
    if len(prompts) < MIN_PROMPTS:
        return 0

    try:
        started = datetime.fromisoformat(first_ts.replace("Z", "+00:00"))
    except Exception:
        started = datetime.now(timezone.utc)
    day = started.astimezone().date().isoformat()
    year, month = day[:4], day[5:7]
    repo = Path(cwd).name or "unknown"

    title = clip(prompts[0], MAX_TITLE_CHARS)
    note_dir = VAULT / "memories" / year / month
    note_dir.mkdir(parents=True, exist_ok=True)
    if already_filed(note_dir, session_id):
        return 0
    # `<day> <repo> - <topic>`. The session id lives in frontmatter, not in the
    # stem: it is eight characters of noise in every graph label and listing,
    # and uniqueness is already covered by the `(2)` suffix below.
    note_path = claim(note_dir, f"{day} {slug(repo)} \u2014 {slug(title)}")

    summary = clip(prompts[0], MAX_PROMPT_CHARS)
    if len(prompts) > 1:
        summary = f"{summary} (+{len(prompts) - 1} prompts)"

    lines = [
        "---",
        f"date: {day}",
        f"description: {q(summary, 150)}",
        "tags:",
        "  - session-log",
        "source: session-log",
        "scope: project",
        "projects:",
        f"  - {q(repo)}",
        f"session: {session_id}",
        f"cwd: {q(cwd)}",
        "---",
        "",
        f"# {title}",
        "",
        f"Session in `{repo}` on {day}. {len(prompts)} prompts, "
        f"{len(files)} files touched.",
        "",
        "## Prompts",
        "",
    ]
    lines += [f"- {clip(p, MAX_PROMPT_CHARS)}" for p in prompts[:20]]
    if len(prompts) > 20:
        lines.append(f"- _(+{len(prompts) - 20} more)_")

    if files:
        lines += ["", "## Files touched", ""]
        lines += [f"- `{f}`" for f in files[:40]]
        if len(files) > 40:
            lines.append(f"- _(+{len(files) - 40} more)_")

    if replies:
        lines += ["", "## Last output", "", clip(replies[-1], 1200)]
    lines += ["", "## Related", "", "- [[Session Log]]", ""]
    note_path.write_text("\n".join(lines), encoding="utf-8")

    index = VAULT / "brain" / "Session Log.md"
    index.parent.mkdir(parents=True, exist_ok=True)
    link = f"- [[{note_path.stem}]] — {repo} — {clip(summary, 100)}"
    if index.exists():
        existing = index.read_text(encoding="utf-8", errors="replace")
        if f"[[{note_path.stem}]]" in existing:
            return 0
    else:
        index.write_text(
            "---\n"
            f"date: {day}\n"
            "description: 'Index of session logs filed into the vault'\ntags:\n"
            "  - index\n"
            "  - brain\n"
            "---\n\n"
            "# Session Log\n\n"
            "One line per session, appended by the SessionEnd hook. "
            "Notes live in `memories/YYYY/MM/`, named "
            "`YYYY-MM-DD <repo> \u2014 <topic>`, where the topic is the first "
            "prompt cut to 44 characters on a word boundary. The session id is "
            "in each note's frontmatter, not its filename.\n\n",
            encoding="utf-8",
        )
        existing = ""
    with index.open("a", encoding="utf-8") as fh:
        if existing and not existing.endswith("\n"):
            fh.write("\n")
        fh.write(link + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
