"""使用临时数据库验证双索引维护和查询，模型响应均由测试提供。"""

import json
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

META = Path(__file__).resolve().parents[1] / "meta-skills"
SCRIPTS = META / "skill-indexer/scripts"
sys.path[:0] = [str(SCRIPTS), str(META / "skill-registry/scripts")]
try:
    import skill_index as index
    import search_skills as search
finally:
    del sys.path[:2]


def embeddings(endpoint, payload):
    assert endpoint == "embeddings"
    return {
        "data": [
            {"index": i, "embedding": [0, 1] if word == "蓝天" else [1, 0]}
            for i, word in reversed(list(enumerate(payload["input"])))
        ]
    }


class IndexTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(os, "environ", dict(os.environ)))
        self.db = Path(self.enterContext(tempfile.TemporaryDirectory())) / "目录 #.db"
        self.entries = {"a": "小说", "b": "故事", "c": "蓝天"}
        self.enterContext(
            patch.dict(
                os.environ,
                CCS_API_KEY="temporary-test-value",
                CCS_BASE_URL="https://gateway.invalid/v1",
                CCS_EMBEDDING_MODEL="sample",
            )
        )
        self.request = self.enterContext(
            patch.object(search, "request_model", side_effect=embeddings)
        )

    def test_lookup_filters_stale_and_encodes_only_query(self):
        index.update(self.db, self.entries, online=True)
        self.request.reset_mock()
        self.assertEqual(
            index.lookup(self.db, "小说", self.entries, False),
            (["a", "b"], ["fts", "related"]),
        )
        self.request.assert_not_called()
        paths, stages = index.lookup(self.db, "晴朗", self.entries, True)
        self.assertEqual(paths[0], "a")
        self.assertIn("embeddings", stages)
        self.assertEqual(self.request.call_args.args[1]["input"], ["晴朗"])
        self.entries.pop("b")
        self.entries["a"] = "其他"
        self.assertEqual(index.lookup(self.db, "小说", self.entries, False)[0], [])
        self.assertEqual(index.lookup(self.db, "晴朗", self.entries, True)[0], ["c"])

    def test_incremental_and_gateway_change(self):
        index.update(self.db, self.entries, online=False)
        self.request.assert_not_called()
        index.update(self.db, self.entries, online=True)
        self.request.reset_mock()
        index.update(self.db, self.entries, online=True)
        self.request.assert_not_called()
        self.entries.pop("b")
        self.entries["c"] = "大海"
        index.update(self.db, self.entries, online=True)
        self.assertEqual(self.request.call_args.args[1]["input"], ["大海"])
        self.assertEqual(index.lookup(self.db, "故事", {"b": "故事"}, False)[0], [])
        for variable, value in [
            ("CCS_BASE_URL", "https://other.invalid/v1"),
            ("CCS_EMBEDDING_MODEL", "another"),
        ]:
            self.request.reset_mock()
            os.environ[variable] = value
            self.assertEqual(
                index.lookup(self.db, "小说", self.entries, True)[0], ["a"]
            )
            self.request.assert_not_called()
            index.update(self.db, self.entries, online=True)
            self.assertCountEqual(
                self.request.call_args.args[1]["input"], self.entries.values()
            )
        self.assertNotIn(b"temporary-test-value", self.db.read_bytes())
        self.assertNotIn(b"gateway.invalid", self.db.read_bytes())

    def test_offline_update_and_failed_switch_keep_existing_vectors(self):
        index.update(self.db, self.entries, online=True)
        os.environ["CCS_EMBEDDING_MODEL"] = "new"
        self.request.side_effect = TimeoutError
        with self.assertRaises(ValueError), self.assertLogs(level="WARNING"):
            index.update(self.db, self.entries, online=True)
        self.assertEqual(
            index.update(self.db, self.entries, online=False)["vectors"], 3
        )
        with patch.dict(os.environ, clear=True):
            self.assertEqual(
                index.lookup(self.db, "小说", self.entries, False)[0], ["a", "b"]
            )

    def test_resume_after_invalid_batch(self):
        self.request.side_effect = [embeddings("embeddings", {"input": ["小说"]}), {}]
        with patch.object(index, "BATCH_SIZE", 1), self.assertLogs(level="WARNING"):
            result = index.update(self.db, self.entries, online=True)
        self.assertEqual(result["pending"], 2)
        self.assertEqual(index.lookup(self.db, "故事", self.entries, False)[0], ["b"])
        self.request.side_effect = embeddings
        result = index.update(self.db, self.entries, online=True)
        self.assertEqual(result["pending"], 0)
        self.assertEqual(self.request.call_args.args[1]["input"], ["故事", "蓝天"])
        self.request.side_effect = TimeoutError
        with self.assertLogs(level="WARNING"):
            self.assertEqual(
                index.lookup(self.db, "小说", self.entries, True)[0], ["a", "b"]
            )

    def test_readonly_and_unrelated_database(self):
        with self.assertRaises(sqlite3.Error):
            index.lookup(self.db, "小说", self.entries, False)
        self.assertFalse(self.db.exists())
        connection = sqlite3.connect(self.db)
        connection.execute("CREATE TABLE unrelated(id)")
        connection.close()
        before = self.db.read_bytes()
        with self.assertRaises(ValueError):
            index.update(self.db, self.entries, online=False, rebuild=True)
        self.assertEqual(self.db.read_bytes(), before)

    def test_failed_write_rolls_back_and_export_works_without_credentials(self):
        index.update(self.db, self.entries, online=True)
        target = self.db.with_name("portable.db")
        with patch.object(index, "neighbors", side_effect=sqlite3.OperationalError):
            with self.assertRaises(sqlite3.OperationalError):
                index.update(self.db, {"a": "海洋"}, online=True)
        with closing(index.readonly(self.db)) as conn:
            result = index.status(conn, self.entries, check=True)
            self.assertFalse(result["stale"])
            self.assertEqual(result["vectors"], 3)
            index.export(conn, target)
        self.request.reset_mock()
        with patch.dict(os.environ, clear=True):
            self.assertEqual(
                index.lookup(target, "小说", self.entries, True),
                (["a", "b"], ["fts", "related"]),
            )
        self.request.assert_not_called()

    def test_invalid_dimensions_rejected(self):
        index.update(self.db, self.entries, online=True)
        self.entries["d"] = "海洋"
        self.request.return_value = {"data": [{"index": 0, "embedding": [1]}]}
        self.request.side_effect = None
        with self.assertLogs(level="WARNING"):
            result = index.update(self.db, self.entries, online=True)
        self.assertTrue(result["failed"])
        self.assertEqual(result["pending"], 1)
        self.assertEqual(index.lookup(self.db, "海洋", self.entries, False)[0], ["d"])
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("UPDATE docs SET vector=X'00' WHERE path='a'")
            with self.assertRaises(ValueError):
                index.status(conn, self.entries, check=True)

    def test_export_only_current_documents_and_check_missing_edges(self):
        index.update(self.db, {**self.entries, "z": "obsoleteuniqueterm"}, True)
        index.update(self.db, self.entries, True)
        target = self.db.with_name("snapshot.db")
        with closing(sqlite3.connect(self.db)) as conn, conn:
            conn.execute("CREATE TABLE private(note TEXT)")
            conn.execute("INSERT INTO private VALUES ('privateuniqueterm')")
            conn.commit()
            index.export(conn, target)
            self.assertNotIn(b"privateuniqueterm", target.read_bytes())
            self.assertNotIn(b"obsoleteuniqueterm", target.read_bytes())
            conn.execute("DELETE FROM related")
            with self.assertRaises(ValueError):
                index.status(conn, self.entries, check=True)
        self.assertEqual(
            index.lookup(target, "小说", self.entries, False)[0], ["a", "b"]
        )

    def test_sync_seeds_portable_for_offline_removal(self):
        index.update(self.db, self.entries, online=True)
        portable = self.db.with_name("portable.db")
        with closing(index.readonly(self.db)) as source:
            index.export(source, portable)
        self.db.unlink()
        self.entries.pop("b")
        self.request.reset_mock()
        with (
            patch.object(index, "PORTABLE_DB", portable),
            patch.object(index, "candidates", return_value=self.entries.items()),
        ):
            self.assertEqual(index.sync_registry(self.db, online=False), 0)
        self.request.assert_not_called()
        with closing(index.readonly(portable)) as source:
            self.assertEqual(index.status(source, self.entries, check=True)["pending"], 0)
            paths = set(dict(source.execute("SELECT path,hash FROM docs")))
            self.assertEqual(paths, {"a", "c"})

    def test_sync_rejects_changed_source_and_keeps_portable(self):
        index.update(self.db, self.entries, online=True)
        portable = self.db.with_name("portable.db")
        with closing(index.readonly(self.db)) as source:
            index.export(source, portable)
        before = portable.read_bytes()
        self.entries.pop("b")
        changed = {**self.entries, "d": "新内容"}
        with (
            patch.object(index, "PORTABLE_DB", portable),
            patch.object(
                index, "candidates", side_effect=[self.entries.items(), changed.items()]
            ),
            self.assertLogs(level="ERROR"),
        ):
            self.assertEqual(index.sync_registry(self.db, online=False), 1)
        self.assertEqual(portable.read_bytes(), before)

    def test_sync_rejects_concurrent_writer(self):
        with index.sync_lock(self.db), self.assertLogs(level="ERROR"):
            with self.assertRaises(sqlite3.OperationalError):
                index.sync_registry(self.db, online=False)

    def test_cli_offline_export(self):
        def run(*args):
            return subprocess.run(
                [
                    sys.executable,
                    str(SCRIPTS / "skill_index.py"),
                    *args,
                    "--db",
                    self.db,
                    "--offline",
                ],
                capture_output=True,
                env={k: v for k, v in os.environ.items() if not k.startswith("CCS_")},
                timeout=30,
            )

        for command in ("rebuild", "update", "status", "check"):
            result = run(command)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertGreater(json.loads(result.stdout)["pending"], 0)
        target = self.db.with_name("导出.db")
        result = run("export", target)
        self.assertEqual(result.returncode, 0, result.stderr)
        before = target.read_bytes()
        self.assertNotEqual(run("export", target).returncode, 0)
        self.assertEqual(target.read_bytes(), before)
        paths, stages = index.lookup(target, "书签", dict(index.candidates()), False)
        self.assertIn("fts", stages)
        self.assertIn("management/workspace-organizer", paths)
