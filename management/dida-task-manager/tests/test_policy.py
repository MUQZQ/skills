import unittest
from pathlib import Path

POLICY_FILE = Path(__file__).resolve().parents[1] / "agents" / "openai.yaml"


class DidaPolicyContractTest(unittest.TestCase):
    def test_task_data_cannot_be_read_by_implicit_invocation(self) -> None:
        content = POLICY_FILE.read_text(encoding="utf-8")
        self.assertIn("allow_implicit_invocation: false", content)
        self.assertNotIn("allow_implicit_invocation: true", content)

    def test_heartbeat_requires_explicit_user_authorization(self) -> None:
        skill = (POLICY_FILE.parents[1] / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("只有用户显式创建或启用的 heartbeat", skill)
        self.assertIn("不得由隐式调用启动", skill)

    def test_task_content_must_be_redacted_before_output(self) -> None:
        skill = (POLICY_FILE.parents[1] / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("最小必要字段", skill)
        self.assertIn("密码、Token、API Key", skill)
        self.assertIn("脱敏", skill)
        self.assertIn("不得写入日志、摘要或任务回写", skill)

    def test_management_actions_and_cleanup_boundaries(self) -> None:
        skill = (POLICY_FILE.parents[1] / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("同一决定只保留一条行动", skill)
        self.assertIn("不按 Issue、PR、US 或 BUG 逐条建卡", skill)
        self.assertIn("删除前重读核对 ID、版本及范围", skill)
        self.assertIn("已完成历史", skill)
        self.assertNotIn("issue 关闭 → 滴答任务完成", skill)
        self.assertNotIn("正向（权威源 → 滴答）自动", skill)


if __name__ == "__main__":
    unittest.main()
