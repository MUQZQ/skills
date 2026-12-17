"""覆盖真实注册表、命令行及可选模型的降级路径。"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "meta-skills/skill-registry/scripts"
sys.path.insert(0, str(SCRIPTS))
try:
    import search_skills as search
finally:
    sys.path.pop(0)

QUERY = "整理浏览器收藏夹"
EXPECTED = "management/workspace-organizer"


class SearchTests(unittest.TestCase):
    def test_discovery_uses_description_without_body(self):
        documents = dict(search.candidates())
        self.assertIn("同步 skills", documents["meta-skills/agents-sync"])
        self.assertNotIn("链接优先", documents["meta-skills/agents-sync"])
        self.assertIn(
            "meta-skills/agents-sync", search.search("同步skills", True)["candidates"]
        )

    def test_bad_database_falls_back_without_network(self):
        with patch.object(search, "request_model") as request:
            result = search.search(QUERY, True, db=Path(__file__))
            self.assertIn(EXPECTED, result["candidates"])
            request.assert_not_called()

    def setUp(self):
        # 使用进程环境的副本，避免 Windows 还原空值变量时将其删除。
        self.enterContext(patch.object(os, "environ", dict(os.environ)))
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(Path, "home", return_value=self.folder))
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "CCS_BASE_URL": "https://example.invalid/v1",
                    "CCS_API_KEY": "test",
                    "CCS_EMBEDDING_MODEL": "embedding",
                    "CCS_RERANKER_MODEL": "reranker",
                },
            )
        )

    def test_cli_without_configuration(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("CCS_")}
        output = subprocess.check_output(
            [
                sys.executable,
                str(SCRIPTS / "search_skills.py"),
                QUERY,
                "--db",
                str(self.folder / "missing.db"),
            ],
            env=env,
        )
        result = json.loads(output)
        self.assertEqual(result["stages"], ["local"])
        self.assertIn(EXPECTED, result["candidates"])

    def test_no_requests_needed(self):
        with patch.object(search, "request_model") as request:
            self.assertEqual(
                search.search("workspace-organizer")["candidates"], [EXPECTED]
            )
            self.assertIn(EXPECTED, search.search(QUERY, offline=True)["candidates"])
            self.assertEqual(
                search.search("nonexistentterm", offline=True)["candidates"], []
            )
            request.assert_not_called()

    def test_stale_index_cannot_hide_local_match(self):
        sys.path.insert(0, str(search.INDEX_SCRIPTS))
        try:
            import skill_index
        finally:
            sys.path.pop(0)
        key = "meta-skills/skill-indexer"
        entries = dict(search.candidates())
        for old in (None, entries[key] + "旧描述"):
            with self.subTest(old=bool(old)):
                if old:
                    entries[key] = old
                else:
                    entries.pop(key)
                db = self.folder / "stale.db"
                skill_index.update(db, entries, False)
                self.assertEqual(
                    search.search("增量向量化", True, db)["candidates"][0], key
                )

    def test_query_timeout_never_retries_with_documents(self):
        sys.path.insert(0, str(search.INDEX_SCRIPTS))
        try:
            import skill_index
        finally:
            sys.path.pop(0)
        db = self.folder / "existing.db"
        with patch.object(
            skill_index, "encode", side_effect=lambda texts, dim: [[1.0]] * len(texts)
        ):
            skill_index.update(db, dict(search.candidates()), True)
        with (
            patch.dict(os.environ, CCS_RERANKER_MODEL=""),
            patch.object(search, "request_model", side_effect=TimeoutError) as request,
            self.assertLogs(level="WARNING"),
        ):
            result = search.search("zzzzzzzzzz", db=db)
        self.assertEqual(result["candidates"], [])
        request.assert_called_once_with(
            "embeddings", {"input": ["zzzzzzzzzz"], "model": "embedding"}
        )

    def test_invalid_or_unreachable_models(self):
        baseline = search.search(QUERY, offline=True)
        with (
            patch.object(
                search, "request_model", side_effect=[TimeoutError(), {"results": []}]
            ),
            self.assertLogs(level="WARNING") as logs,
        ):
            self.assertEqual(search.search(QUERY), baseline)
        self.assertEqual(len(logs.output), 2)

    def test_available_stages(self):
        def reply(endpoint, payload):
            if endpoint == "embeddings":
                return {
                    "data": [
                        {
                            "index": i,
                            "embedding": [1, 0]
                            if i == 0 or "workspace-organizer" in doc
                            else [0, 1],
                        }
                        for i, doc in reversed(list(enumerate(payload["input"])))
                    ]
                }
            return {
                "results": [
                    {"index": i, "relevance_score": int("workspace-organizer" in doc)}
                    for i, doc in enumerate(payload["documents"])
                ]
            }

        for embedding, rerank in [(True, False), (False, True), (True, True)]:
            with (
                self.subTest(embedding=embedding, rerank=rerank),
                patch.dict(
                    os.environ,
                    {
                        "CCS_EMBEDDING_MODEL": "e" if embedding else "",
                        "CCS_RERANKER_MODEL": "r" if rerank else "",
                    },
                ),
                patch.object(search, "request_model", side_effect=reply),
            ):
                result = search.search(QUERY)
                self.assertEqual(result["candidates"][0], EXPECTED)
                self.assertEqual(
                    result["stages"],
                    ["local"] + ["embeddings"] * embedding + ["rerank"] * rerank,
                )

    def test_invalid_indices(self):
        with self.assertRaises(ValueError):
            search.indexed([{"index": 0, "score": 1}] * 2, 2, "score")

    def test_portable_database_offline_cli(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("CCS_")}
        indexer = search.INDEX_SCRIPTS / "skill_index.py"
        source = self.folder / "source.db"
        exported = self.folder / "便携库.db"
        for args in (["update", "--offline"], ["export", str(exported)]):
            subprocess.check_output(
                [sys.executable, str(indexer), *args, "--db", str(source)], env=env
            )
        snapshot = exported.read_bytes()
        for query, expected in [
            ("增量向量化", "meta-skills/skill-indexer"),
            ("把技能同步到各个客户端", "meta-skills/agents-sync"),
            (QUERY, EXPECTED),
        ]:
            with self.subTest(query=query):
                output = subprocess.check_output(
                    [
                        sys.executable,
                        str(SCRIPTS / "search_skills.py"),
                        query,
                        "--db",
                        str(exported),
                    ],
                    env=env,
                )
                result = json.loads(output)
                self.assertIn("fts", result["stages"])
                self.assertIn(expected, result["candidates"])
        self.assertEqual(exported.read_bytes(), snapshot)
