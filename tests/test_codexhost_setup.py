"""使用真实 CodexHost CLI 在临时用户目录验证部署行为。"""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "meta-skills/agents-sync/scripts/setup_codexhost.py"
CLI = os.environ.get("CODEXHOST_CLI_PATH") or shutil.which("codexhost")


@unittest.skipUnless(
    sys.platform == "win32" and sys.version_info >= (3, 12) and CLI,
    "需要 Windows、Python 3.12+ 与 CodexHost CLI",
)
class DeploymentTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="验证部署 ")
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name) / "home"
        self.home.mkdir()
        self.data = Path(temp.name) / "host"

    def run_setup(self, *args, code=0):
        env = dict(
            os.environ,
            USERPROFILE=str(self.home),
            HOME=str(self.home),
            CODEXHOST_DATA_DIR=str(self.data),
            CODEXHOST_CLI_PATH=CLI,
            PYTHONUTF8="1",
        )
        run = subprocess.run(
            [sys.executable, SCRIPT, *args],
            env=env,
            capture_output=True,
            encoding="utf-8",
            timeout=60,
        )
        self.assertEqual(run.returncode, code, run.stderr + run.stdout)
        return run.stdout

    def test_preview_install_repeat_and_existing_role(self):
        self.run_setup()
        self.assertFalse(self.data.exists())
        self.assertEqual(list(self.home.iterdir()), [])
        self.run_setup("--apply")
        roles = self.data / "roles"
        self.assertEqual(len(list(roles.glob("*.md"))), 6)
        registry = "skill-domain-mapping.yaml"
        domains = json.loads((ROOT / registry).read_bytes())["domains"]
        for client in [".codex", ".claude", ".pi/agent", ".zcode"]:
            folder = self.home / client
            instruction = folder / ("CLAUDE.md" if client == ".claude" else "AGENTS.md")
            self.assertEqual(
                instruction.read_bytes(), (ROOT / "AGENTS.md").read_bytes()
            )
            self.assertEqual(
                (folder / "skills" / registry).read_bytes(),
                (ROOT / registry).read_bytes(),
            )
            for domain in domains:
                link = folder / "skills" / domain
                self.assertTrue(link.is_junction() and link.samefile(ROOT / domain))
        self.assertIn("待补 0 项", self.run_setup("--apply"))
        glove = roles / "white-glove.md"
        self.assertIn(b"deepseek/deepseek-flash", glove.read_bytes())
        custom = glove.read_bytes() + b"\nCustom prompt\n"
        glove.write_bytes(custom)
        self.run_setup("--apply", code=1)
        self.assertEqual(glove.read_bytes(), custom)
        self.run_setup("--apply", "--keep-roles")
        self.assertEqual(glove.read_bytes(), custom)

    def test_parent_junction_rejected_before_writes(self):
        import _winapi

        outside = self.home.parent / "outside"
        outside.mkdir()
        _winapi.CreateJunction(str(outside), str(self.home / ".zcode"))
        self.run_setup("--apply", code=1)
        self.assertEqual(list(outside.iterdir()), [])
        self.assertFalse(self.data.exists())
        self.assertFalse((self.home / ".codex").exists())


if __name__ == "__main__":
    unittest.main()
