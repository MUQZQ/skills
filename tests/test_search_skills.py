"""覆盖真实注册表、命令行及可选模型的降级路径。"""

import json
import os
from pathlib import Path
import subprocess
import sys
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
    def setUp(self):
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
            [sys.executable, str(SCRIPTS / "search_skills.py"), QUERY], env=env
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
