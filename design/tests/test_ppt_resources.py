"""从实际入口验证 PPT 可选素材，不依赖其他 Skill。"""

import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ppt-master" / "scripts"))

import resource_packs as packs
import sound_sync
from confirm_ui import server as confirm


class ResourceTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="PPT 素材 ")
        self.addCleanup(tmp.cleanup)
        self.project = Path(tmp.name)
        env = patch.dict(os.environ, {"PPT_MASTER_RESOURCES": ""})
        env.start()
        self.addCleanup(env.stop)
        self.client = confirm.create_app(
            str(self.project), idle_timeout=0
        ).test_client()

    def test_rendering_only(self):
        data = self.client.get("/api/ai-image-comparison").get_json()
        self.assertEqual(list(data), ["rendering"])
        self.assertEqual(len(data["rendering"]), 20)
        url = "/ai-image-comparison/rendering/vector-illustration.png"
        with self.client.get(url) as image:
            self.assertEqual(image.status_code, 200)
            self.assertTrue(image.data.startswith(b"\x89PNG"))
        for path in (
            "palette/flat.png",
            "rendering/missing.png",
            "rendering/_manifest.json",
        ):
            self.assertEqual(
                self.client.get("/ai-image-comparison/" + path).status_code, 404
            )

    def test_sound_selection_and_batch_validation(self):
        self.assertEqual(len(sound_sync.list_sounds()), 186)
        name = "bigsoundbank/1797"
        self.assertEqual(sound_sync.sync_sounds(self.project, [name, "?"]), ([], ["?"]))
        self.assertFalse((self.project / "sounds").exists())
        self.assertEqual(
            sound_sync.sync_sounds(self.project, [name, name]), ([name], [])
        )
        wanted = self.project / "sounds" / (name + ".wav")
        self.assertEqual(list(self.project.rglob("*.wav")), [wanted])
        self.assertEqual(
            hashlib.sha256(wanted.read_bytes()).hexdigest(),
            sound_sync.list_sounds(name)[0]["sha256"],
        )

    def test_core_only(self):
        env = {"PPT_MASTER_RESOURCES": str(self.project / "无资源")}
        with patch.dict(os.environ, env):
            self.assertFalse(
                self.client.get("/api/catalogs").get_json()["galleryAvailable"]
            )
            self.assertEqual(
                self.client.get("/api/ai-image-comparison").get_json(),
                {"rendering": []},
            )
            self.assertEqual(
                self.client.get("/ai-image-comparison/rendering/flat.png").status_code,
                404,
            )
            self.assertEqual(len(sound_sync.list_sounds()), 186)
            self.assertEqual(sound_sync.sync_sounds(self.project, []), ([], []))
            self.assertEqual(sound_sync.sync_sounds(self.project, ["?"]), ([], ["?"]))
            with self.assertRaisesRegex(packs.PackUnavailable, "ppt-master-sounds.zip"):
                sound_sync.sync_sounds(self.project, ["bigsoundbank/1797"])
            self.assertFalse((self.project / "sounds").exists())
            with self.assertRaisesRegex(packs.PackUnavailable, "ppt-master-decks.zip"):
                packs.deck_root("qyf_ppt_html")
        self.assertTrue(self.client.get("/api/catalogs").get_json()["galleryAvailable"])

    def test_cli_resolves_workspace_from_another_directory(self):
        command = [sys.executable, str(packs.CORE / "scripts/resource_packs.py")]
        for args in (["--status"], ["decks", "group-management-report"]):
            result = subprocess.run(
                [*command, *args],
                cwd=self.project,
                capture_output=True,
                encoding="utf-8",
                timeout=30,
                check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            if args == ["--status"]:
                self.assertEqual(
                    json.loads(result.stdout),
                    {"gallery": True, "sounds": True, "decks": True},
                )
            else:
                self.assertEqual(Path(result.stdout.strip()), packs.deck_root(args[1]))

    def test_select_only_requested_archive(self):
        location = self.project / "独立安装"
        core = location / "ppt-master"
        core.mkdir(parents=True)
        cache = self.project / "缓存"
        specs = {}
        for pack in ("gallery", "sounds"):
            archive = location / f"ppt-master-{pack}.zip"
            with ZipFile(archive, "w") as output:
                output.writestr(f"ppt-master-resources/{pack}/example", pack)
            specs[pack] = {
                "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                "size": archive.stat().st_size,
                "files": {"example": len(pack)},
            }
        (core / "resource-packs.json").write_text(json.dumps(specs), encoding="utf-8")
        env = {"PPT_MASTER_CACHE": str(cache), "PPT_MASTER_RESOURCES": ""}
        with patch.object(packs, "CORE", core), patch.dict(os.environ, env):
            with self.assertRaisesRegex(packs.PackUnavailable, "ppt-master-decks.zip"):
                packs.pack_root("decks")
            self.assertFalse(cache.exists())
            with ThreadPoolExecutor(max_workers=3) as pool:
                calls = list(pool.map(packs.pack_root, ["sounds"] * 3))
            self.assertEqual(len(set(calls)), 1)
            self.assertEqual((calls[0] / "example").read_bytes(), b"sounds")
            self.assertEqual(
                [d.name for d in cache.iterdir()], [specs["sounds"]["sha256"]]
            )
            (calls[0] / "example").unlink()
            restored = packs.pack_root("sounds") / "example"
            self.assertEqual(restored.read_bytes(), b"sounds")
            (location / "ppt-master-gallery.zip").write_bytes(b"corrupt")
            with self.assertRaisesRegex(packs.PackUnavailable, "校验失败"):
                packs.pack_root("gallery")
            self.assertFalse((cache / specs["gallery"]["sha256"]).exists())

    def test_transformed_preset_paths_preserve_frame(self):
        for svg in packs.pack_root("decks").glob("*/templates/*.svg"):
            for group in ET.parse(svg).iter():
                if group.get("transform"):
                    for path in group.iter("{http://www.w3.org/2000/svg}path"):
                        if path.get("data-pptx-prst"):
                            with self.subTest(svg=svg.name, shape=group.get("id")):
                                self.assertTrue(path.get("data-pptx-frame"))

    def test_selected_deck_paths(self):
        index = packs.CORE / "templates/decks/qyf_index.json"
        catalog = json.loads(index.read_text(encoding="utf-8"))
        self.assertEqual(len(catalog), 7)
        for name, spec in catalog.items():
            directory = packs.deck_root(name) / "templates"
            self.assertTrue((directory / "design_spec.md").is_file(), name)
            self.assertEqual(
                len(list(directory.glob("*.svg"))), spec["page_count"], name
            )
        self.assertTrue(
            (packs.deck_root("qyf_ppt_html") / "prompt_contract.md").is_file()
        )
        with self.assertRaises(packs.PackUnavailable):
            packs.deck_root("../not-a-deck")
