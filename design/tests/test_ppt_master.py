"""PPT Master 本地服务、项目文件与导入边界回归。"""

import io
import os
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "ppt-master" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import server_common  # noqa: E402
from confirm_ui import server as confirm  # noqa: E402
from project_management.cli import ProjectManager  # noqa: E402
from _conversion_profile import _public_url  # noqa: E402
from svg_editor import server as editor  # noqa: E402
from workflow_transcript import _AutomaticTranscript  # noqa: E402


class PreviewTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="ppt project ")
        self.addCleanup(tmp.cleanup)
        self.project = Path(tmp.name)
        self.slides = self.project / "svg_output"
        self.slides.mkdir()
        self.file = self.slides / "slide.svg"
        self.file.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720">'
            '<text id="a" data-edit-target="true" data-edit-annotation="甲">A</text>'
            '<text id="b" data-edit-target="true" data-edit-annotation="乙">B</text></svg>',
            encoding="utf-8",
        )
        self.open_editor()

    def open_editor(self):
        self.client = editor.create_app(str(self.project), idle_timeout=0).test_client()
        identity = self.client.get("/api/health").get_json()
        self.headers = {"X-PPT-Master": identity["instance"]}
        self.slide = "/api/slide/slide.svg"

    def save(self):
        return self.client.post("/api/save-all", headers=self.headers)

    def annotations(self):
        return [e.get("data-edit-annotation") for e in ET.parse(self.file).getroot()]

    def test_standalone_commands_from_project_directory(self):
        for name in ("attribution_guard", "template_fill_pptx", "native_enhance_pptx",
                     "native_narration_pptx", "svg_to_pptx"):
            with self.subTest(name=name):
                options = [] if name == "attribution_guard" else ["--help"]
                result = subprocess.run(
                    [sys.executable, str(SCRIPTS / (name + ".py")), *options],
                    cwd=self.project, capture_output=True, timeout=30, check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_reopen_edit_merge_and_delete(self):
        response = self.client.post(
            self.slide + "/edit", json={"element_id": "a", "text": "改"}, headers=self.headers
        )
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.annotations(), ["甲", "乙"])
        self.assertEqual(ET.parse(self.file).getroot()[0].text, "改")
        self.open_editor()
        r = self.client.post(
            self.slide + "/annotate",
            json={"element_id": "a", "annotation": "新"},
            headers=self.headers,
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.annotations(), ["新", "乙"])
        self.open_editor()
        self.client.delete(self.slide + "/annotate/b", headers=self.headers)
        self.assertEqual(len(self.client.get(self.slide).get_json()["annotations"]), 1)
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.annotations(), ["新", None])

    def test_failed_save_preserves_file_and_pending_changes(self):
        self.client.delete(self.slide + "/annotate/a", headers=self.headers)
        original = self.file.read_bytes()
        self.file.unlink()
        self.assertEqual(self.save().status_code, 409)
        self.file.write_bytes(b"<svg")
        self.assertEqual(self.save().status_code, 409)
        self.file.write_bytes(original)
        with patch.object(editor.os, "replace", side_effect=PermissionError("locked")):
            self.assertEqual(self.save().status_code, 500)
        self.assertEqual(self.file.read_bytes(), original)
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.annotations(), [None, "乙"])

    def test_outside_svg_directory_is_rejected(self):
        other = self.slides.rename(self.project / "svg_output_other")
        if os.name == "nt":
            subprocess.run(
                ["cmd.exe", "/d", "/c", "mklink", "/J", str(self.slides), str(other)],
                check=True, capture_output=True,
            )
            self.addCleanup(self.slides.rmdir)
        else:
            self.slides.symlink_to(other, target_is_directory=True)
        self.assertEqual(self.client.get("/api/slides").get_json()["slides"], [])
        self.assertEqual(self.client.get(self.slide).status_code, 400)
        r = self.client.delete(self.slide + "/annotate/a", headers=self.headers)
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.annotations(), ["甲", "乙"])

    def test_assets_are_confined_to_project(self):
        for name in ("assets", "images", "icons"):
            folder = self.project / name
            folder.mkdir()
            (folder / "image.svg").write_bytes(self.file.read_bytes())
            if name != "icons":
                response = self.client.get(f"/{name}/image.svg")
                self.assertEqual(response.status_code, 200)
                response.close()
            other = folder.rename(self.project / (name + "_other"))
            if os.name == "nt":
                subprocess.run(
                    ["cmd.exe", "/d", "/c", "mklink", "/J", str(folder), str(other)],
                    check=True, capture_output=True,
                )
                self.addCleanup(folder.rmdir)
            else:
                folder.symlink_to(other, target_is_directory=True)
            if name == "icons":
                _, warnings = editor._inline_icons('<use data-icon="image"/>', folder)
                self.assertIn("Linked icon root", warnings[0]["reason"])
            else:
                self.assertEqual(self.client.get(f"/{name}/image.svg").status_code, 404)
        self.assertEqual(self.client.get("/image.svg").status_code, 404)

    def test_recovered_confirm_session_identifies_the_same_project(self):
        def start():
            return confirm.create_app(str(self.project), idle_timeout=0).test_client()

        old = start().get("/api/health").get_json()
        new = start()
        info = new.get("/api/session").get_json()["server"]
        self.assertEqual(info["service"], old["service"])
        self.assertEqual(info["project"], old["project"])
        self.assertNotEqual(info["instance"], old["instance"])
        self.assertEqual(info["instance"], new.get("/api/health").get_json()["instance"])

    def test_only_own_preview_can_write(self):
        for server in (confirm, editor):
            client = server.create_app(str(self.project), idle_timeout=0).test_client()
            self.assertEqual(client.get("/api/health", headers={"Host": "other.test"}).status_code, 403)
            token = client.get("/api/health").get_json()["instance"]
            for headers in ({}, self.headers, {"X-PPT-Master": token, "Origin": "https://other.test"}):
                status = client.post("/api/shutdown", headers=headers).status_code
                self.assertEqual(status, 403)
            bad = client.post("/api/shutdown", headers={"X-PPT-Master": token})
            self.assertEqual(bad.status_code, 400)

    def test_single_owner_and_unverified_shutdown(self):
        lock = self.project / "server.lock"
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda port: server_common.claim_lock(lock, port), [5101, 5102]))
        self.assertEqual(results.count(None), 1)
        with patch.object(server_common, "matches_server", return_value=False), patch("os.kill") as kill:
            with patch.object(server_common, "process_alive", return_value=True), self.assertLogs("server_common"):
                self.assertEqual(server_common.shutdown_preview(lock, self.project, "svg_editor"), 1)
            kill.assert_not_called()
        self.assertTrue(lock.exists())

    def test_no_private_urls_in_transcript_or_archived_sources(self):
        url = "https://example.invalid/a?X-Amz-Signature=private-test-value"
        log = io.StringIO()
        transcript = _AutomaticTranscript(log, io.StringIO(), ["import", url])
        transcript.start()
        transcript._write("stderr " + url)
        self.assertNotIn("private-test-value", log.getvalue())
        self.assertEqual(_public_url(url), "https://example.invalid/a")
        with self.assertRaisesRegex(ValueError, "Private URL"):
            ProjectManager().import_sources(str(self.project), [url])
        self.assertFalse((self.project / "sources").exists())
        result = subprocess.run(
            [sys.executable, str(SCRIPTS / "source_to_md.py"), url,
             "https://example.invalid/b?token=private-test-value"],
            cwd=self.project, capture_output=True, timeout=20, check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b"Private URL", result.stderr)
        self.assertNotIn(b"private-test-value", result.stdout + result.stderr)
