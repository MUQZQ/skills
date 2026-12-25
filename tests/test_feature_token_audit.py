"""从命令行验证逐轮核算、去重边界与脱敏。"""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = (
    Path(__file__).resolve().parents[1]
    / "independent-tools/feature-token-audit/scripts/summarize.py"
)
HEADER = (
    "batch,stage,session,message_id,uncached,cached,output,total,cost,tags,currency\n"
)
FIRST = "A,映射,private-session,private-msg,3,2,1,6,0.1,重试|重试|异常,CNY\n"
LEGACY = "批次,阶段,Session,北京时间,轮次,输入未命中,输入命中,输出,总Token,估算费用元\n"


class TestFeatureTokenAudit(unittest.TestCase):
    def run_csv(self, text, expected=0):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "逐轮用量.csv"
            path.write_text(text, encoding="utf-8-sig", newline="")
            result = subprocess.run(
                [sys.executable, "-X", "utf8", str(SCRIPT), str(path)],
                check=False,
                capture_output=True,
                encoding="utf8",
                timeout=10,
            )
            self.assertNotIn("private", result.stdout + result.stderr)
            self.assertEqual(result.returncode, expected, result.stderr)
            self.assertEqual(path.read_text(encoding="utf-8-sig"), text)
            return result.stderr if expected else json.loads(result.stdout)

    def test_separate_executions_and_overlapping_tags(self):
        data = self.run_csv(
            HEADER
            + FIRST
            + "B,提取,private-other,private-msg,4,3,2,9,0.2,重试,CNY\nA,提取,private-other,private-two,0,1,0,1,,,CNY\n"
        )
        self.assertEqual(data["sessions"], 2)
        self.assertEqual(
            data["overall"],
            {
                "replies": 3,
                "uncached": 7,
                "cached": 6,
                "output": 3,
                "total": 16,
                "priced": 2,
                "subtotal": "0.3",
                "unpriced": 1,
            },
        )
        self.assertEqual(data["tags"]["重试"]["replies"], 2)
        self.assertEqual(data["tags"]["异常"]["total"], 6)
        self.assertEqual(data["batch"]["A"]["total"], 7)
        self.assertEqual(data["stage"]["提取"]["total"], 10)

    def test_missing_price_differs_from_zero(self):
        self.assertIsNone(
            self.run_csv(HEADER + FIRST.replace("0.1", ""))["overall"]["subtotal"]
        )
        self.assertEqual(
            self.run_csv(HEADER + FIRST.replace("0.1", "0"))["overall"]["subtotal"], "0"
        )

    def test_invalid_input_is_not_silently_counted(self):
        for body, error in [
            (FIRST + FIRST, "回复标识重复"),
            (FIRST.replace(",6,", ",7,"), "不等于总量"),
            (FIRST.replace("0.1", "NaN"), "金额"),
            (FIRST + FIRST.replace("CNY", "USD"), "币种"),
            (FIRST.replace("private-msg", ""), "缺少消息标识"),
            (FIRST.replace("3,2", "-3,2"), "非负整数"),
        ]:
            with self.subTest(error=error):
                self.assertIn(error, self.run_csv(HEADER + body, 2))

    def test_weak_identity_compares_instants_and_allows_step_reset(self):
        row = "A,映射,private,2026-01-01T10:00:00+08:00,1,2,3,4,9,0.05\n"
        other = row.replace("10:00:00+08:00", "02:00:00Z")
        self.assertIn("回复标识重复", self.run_csv(LEGACY + row + other, 2))
        self.assertIn("带时区", self.run_csv(LEGACY + row.replace("+08:00", ""), 2))
        data = self.run_csv(LEGACY + row + other.replace("02:", "03:"))
        self.assertEqual(data["overall"]["replies"], 2)
        self.assertIn("weak", data["identity"])
