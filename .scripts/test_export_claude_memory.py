"""Tests for export-claude-memory.py. Run: python3 .scripts/test_export_claude_memory.py"""
import importlib.util
import tempfile
import unittest
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "export_claude_memory", Path(__file__).with_name("export-claude-memory.py"))
mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mod)

USER = f"-Users-{mod.HOME.name}"


def memory(name, kind, desc):
    return f"---\nname: {name}\ndescription: \"{desc}\"\nmetadata:\n  type: {kind}\n---\n\nBody of {name}.\n"


class ParseTest(unittest.TestCase):
    def test_reads_flat_and_nested_fields(self):
        fields, body = mod.parse(memory("a-b", "feedback", "x: y"))
        self.assertEqual(fields["name"], "a-b")
        self.assertEqual(fields["type"], "feedback")
        self.assertEqual(fields["description"], "x: y")
        self.assertEqual(body, "Body of a-b.\n")

    def test_no_frontmatter_keeps_whole_text(self):
        self.assertEqual(mod.parse("just text"), ({}, "just text"))

    def test_project_label(self):
        self.assertEqual(mod.project_label(USER), "home")
        self.assertEqual(mod.project_label(f"{USER}-code-My-App"), "code-My-App")


class HookTest(unittest.TestCase):
    def test_only_memory_and_global_files_trigger(self):
        def edit(*parts):
            return mod.is_memory_edit(mod.json.dumps({"tool_input": {"file_path": str(mod.CLAUDE.joinpath(*parts))}}))
        self.assertTrue(edit("projects", "x", "memory", "a.md"))
        self.assertTrue(edit("CLAUDE.md"))
        self.assertFalse(edit("projects", "x", "a.jsonl"))
        self.assertFalse(edit("settings.json"))
        self.assertFalse(mod.is_memory_edit('{"tool_input": {"file_path": "/elsewhere/CLAUDE.md"}}'))
        self.assertFalse(mod.is_memory_edit("not json"))


class ExportTest(unittest.TestCase):
    def test_exports_every_memory_searchable_with_project_tag(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            mod.CLAUDE, mod.OUT, mod.INDEX = tmp / "claude", tmp / "out", tmp / "Index.md"
            mod.reindex = lambda: None
            files = {
                f"{USER}/memory/house-rule.md": memory("house-rule", "feedback", "applies everywhere"),
                f"{USER}-app/memory/app-quirk.md": memory("app-quirk", "project", "only for app"),
                f"{USER}-app/memory/me.md": memory("me", "user", "who the user is"),
                f"{USER}-app/memory/MEMORY.md": "- index only\n",
            }
            for rel, text in files.items():
                p = mod.CLAUDE / "projects" / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(text, encoding="utf-8")
            (mod.OUT / "stale.md").parent.mkdir(parents=True)
            (mod.OUT / "stale.md").write_text("old", encoding="utf-8")

            mod.main()

            def tags(rel):
                return (mod.OUT / rel).read_text(encoding="utf-8")
            self.assertIn("  - project/app\n", tags("app/app-quirk.md"))
            self.assertIn("  - project/home\n", tags("home/house-rule.md"))
            # private would hide a note from the om MCP server
            self.assertFalse([p for p in mod.OUT.rglob("*.md") if "  - private\n" in p.read_text(encoding="utf-8")])
            self.assertFalse((mod.OUT / "stale.md").exists())
            self.assertFalse(list(mod.OUT.rglob("MEMORY.md")))
            index = mod.INDEX.read_text(encoding="utf-8")
            for name in ("house-rule", "app-quirk", "me"):
                self.assertIn(f"[[{name}]]", index)


if __name__ == "__main__":
    unittest.main()
