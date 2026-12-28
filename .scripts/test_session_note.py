"""Tests for session-note.py. Run: python3 .scripts/test_session_note.py"""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "session_note", Path(__file__).with_name("session-note.py"))
mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mod)

# Every character a filesystem or a wikilink target cannot carry. `/` and `\`
# re-root a link rather than breaking it loudly, so they belong in this list
# even though a filename could technically survive them being stripped late.
ILLEGAL = '<>:"|?*[]#`/\\'


class SlugTest(unittest.TestCase):
    def test_truncates_on_a_word_boundary_without_a_trailing_separator(self):
        # The defect this closes: strip-then-truncate left a bare separator at
        # the cut, so stems ended `...rapikan-catatan-`.
        s = mod.slug("tolong rapikan semua catatan rapat minggu ini lalu buat ringkasan per topik")
        self.assertLessEqual(len(s), mod.MAX_SLUG_CHARS)
        self.assertEqual(s, s.rstrip(" .-"))
        self.assertFalse(s.endswith(("-", ".", " ")))

    def test_punctuation_becomes_a_separator_never_nothing(self):
        # Deleting it glued `https://github.com/x` into `httpsgithubcomx`.
        s = mod.slug("https://github.com/example/example-repo ini untuk apa?")
        self.assertIn("github.com", s)
        self.assertNotIn("httpsgithub", s)

    def test_no_slug_carries_an_illegal_or_link_breaking_character(self):
        for title in ("[[Home]] #tag | pipe", 'a<b>c:d"e?f*g', "x/y\\z", "dots... here"):
            s = mod.slug(title)
            for ch in ILLEGAL:
                self.assertNotIn(ch, s, f"{ch!r} survived in {s!r} from {title!r}")

    def test_latin_accents_fold_but_other_scripts_survive_intact(self):
        self.assertEqual(mod.slug("Café Münster naïve"), "Cafe Munster naive")
        # NFKD splits Japanese handakuten off its base; a blanket combining-mark
        # strip turned レポート into レホート, corrupting rather than folding.
        self.assertEqual(mod.slug("レポートを作成して"), "レポートを作成して")

    def test_empty_and_reserved_stems_stay_usable(self):
        self.assertEqual(mod.slug(""), "session")
        # Only a title with NOTHING usable falls back. `!` is legal in a stem and
        # terminates no link, so `!!!` is kept -- as the sibling writer keeps it.
        self.assertEqual(mod.slug("<<>>"), "session")
        self.assertEqual(mod.slug("!!!"), "!!!")
        self.assertEqual(mod.slug("CON"), "_CON")
        self.assertEqual(mod.slug("nul"), "_nul")


class ClaimTest(unittest.TestCase):
    def test_suffixes_only_on_collision(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            first = mod.claim(root, "2026-11-09 repo — topic")
            self.assertEqual(first.name, "2026-11-09 repo — topic.md")
            first.write_text("x", encoding="utf-8")
            self.assertEqual(mod.claim(root, "2026-11-09 repo — topic").name,
                             "2026-11-09 repo — topic (2).md")


class AlreadyFiledTest(unittest.TestCase):
    def test_recognises_a_session_by_its_frontmatter_not_its_filename(self):
        # The stem no longer carries the session id, so a second SessionEnd for
        # one session would otherwise file a `(2)` duplicate.
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            sid = "11111111-2222-3333-4444-555555555555"
            self.assertIsNone(mod.already_filed(root, sid))
            (root / "anything.md").write_text(
                f"---\ndate: 2026-11-09\nsession: {sid}\n---\n\n# x\n", encoding="utf-8")
            self.assertIsNotNone(mod.already_filed(root, sid))
            self.assertIsNone(mod.already_filed(root, "00000000-0000-0000-0000-000000000000"))


class EndToEndTest(unittest.TestCase):
    def _run(self, vault, prompts, session_id="abcdef12-0000-0000-0000-000000000000"):
        rows = [{"type": "user", "timestamp": "2026-11-09T01:02:03Z",
                 "message": {"content": p}} for p in prompts]
        with tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False) as fh:
            for r in rows:
                fh.write(json.dumps(r) + "\n")
            transcript = fh.name
        mod.VAULT = vault
        payload = {"transcript_path": transcript, "session_id": session_id,
                   "cwd": "/Users/x/projects/demo"}
        import io
        import sys
        saved = sys.stdin
        sys.stdin = io.StringIO(json.dumps(payload))
        try:
            mod.main()
        finally:
            sys.stdin = saved

    def test_files_one_note_named_by_date_repo_and_topic_and_indexes_it(self):
        with tempfile.TemporaryDirectory() as d:
            vault = Path(d)
            self._run(vault, ["apakah build lulus?", "ulangi test yang gagal"])
            notes = list((vault / "memories/2026/11").glob("*.md"))
            self.assertEqual(len(notes), 1, notes)
            self.assertEqual(notes[0].name, "2026-11-09 demo — apakah build lulus.md")
            index = (vault / "brain/Session Log.md").read_text(encoding="utf-8")
            self.assertIn(f"[[{notes[0].stem}]]", index)
            self.assertIn("YYYY-MM-DD <repo>", index)

    def test_a_second_run_of_one_session_neither_duplicates_nor_reindexes(self):
        with tempfile.TemporaryDirectory() as d:
            vault = Path(d)
            prompts = ["apakah build lulus?", "ulangi test yang gagal"]
            self._run(vault, prompts)
            self._run(vault, prompts)
            self.assertEqual(len(list((vault / "memories/2026/11").glob("*.md"))), 1)
            index = (vault / "brain/Session Log.md").read_text(encoding="utf-8")
            self.assertEqual(index.count("[[2026-11-09 demo — apakah build lulus]]"), 1)

    def test_a_session_below_the_prompt_floor_is_not_filed(self):
        with tempfile.TemporaryDirectory() as d:
            vault = Path(d)
            self._run(vault, ["one prompt only"])
            self.assertFalse((vault / "memories").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
