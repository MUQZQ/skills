"""离线复算单一功能的逐回复用量。只输出已脱敏的分组和计数。"""

import argparse
import csv
import json
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal, localcontext
from pathlib import Path

ALIASES = {
    "批次": "batch",
    "阶段": "stage",
    "Session": "session",
    "北京时间": "time",
    "轮次": "step",
    "输入未命中": "uncached",
    "输入命中": "cached",
    "输出": "output",
    "总Token": "total",
    "估算费用元": "cost",
    "标记（可重叠）": "tags",
}
COUNTS = ("uncached", "cached", "output", "total")
REQUIRED = {"batch", "stage", "session", *COUNTS}


@dataclass
class Usage:
    replies: int = 0
    uncached: int = 0
    cached: int = 0
    output: int = 0
    total: int = 0
    priced: int = 0
    subtotal: Decimal = Decimal(0)

    def add(self, counts, cost):
        self.replies += 1
        for key in COUNTS:
            setattr(self, key, getattr(self, key) + counts[key])
        if cost is not None:
            self.priced += 1
            self.subtotal += cost

    def report(self):
        return {
            **vars(self),
            "subtotal": str(self.subtotal) if self.priced else None,
            "unpriced": self.replies - self.priced,
        }


def identity(row, weak):
    if not weak:
        if not row["message_id"]:
            raise ValueError("缺少消息标识")
        return row["session"], row["message_id"]
    try:
        instant = datetime.fromisoformat(row["time"])
    except ValueError:
        raise ValueError("无效的时间") from None
    if instant.utcoffset() is None or not re.fullmatch(r"[0-9]{1,20}", row["step"]):
        raise ValueError("弱标识需要带时区的时间和数字轮次")
    try:
        return row["session"], instant.astimezone(UTC), int(row["step"])
    except OverflowError:
        raise ValueError("时间超出范围") from None


def summarize(source):
    reader = csv.reader(source, strict=True)
    fields = [ALIASES.get(name, name) for name in next(reader, [])]
    weak = "message_id" not in fields
    if len(set(fields)) != len(fields) or not REQUIRED.issubset(fields):
        raise ValueError("表头重复或缺少必要字段")
    if weak and not {"step", "time"}.issubset(fields):
        raise ValueError("缺少消息标识或时间与轮次")
    currency = None
    seen = set()
    overall = Usage()
    groups = {name: defaultdict(Usage) for name in ("batch", "stage", "tags")}
    for values in reader:
        try:
            row = dict(zip(fields, (v.strip() for v in values), strict=True))
            if not all(row[k] for k in ("session", "batch", "stage")):
                raise ValueError("缺少会话、批次或阶段")
            if "currency" in fields:
                current = row["currency"].upper()
                if not current or (currency and current != currency):
                    raise ValueError("币种缺失或不一致，请分币种核算")
                currency = current
            key = identity(row, weak)
            if key in seen:
                raise ValueError("回复标识重复，请回查原始记录，避免重复计费")
            seen.add(key)
            if not all(re.fullmatch(r"[0-9]{1,20}", row[k]) for k in COUNTS):
                raise ValueError("Token 计数必须为非负整数")
            counts = {k: int(row[k]) for k in COUNTS}
            if (
                counts["uncached"] + counts["cached"] + counts["output"]
                != counts["total"]
            ):
                raise ValueError("输入未命中、命中与输出之和不等于总量")
            price = row.get("cost", "")
            if price and not re.fullmatch(r"[0-9]{1,20}(?:\.[0-9]{1,20})?", price):
                raise ValueError("金额应为非负十进制数，未知请留空")
            cost = Decimal(price) if price else None
            overall.add(counts, cost)
            for name in ("batch", "stage"):
                groups[name][row[name]].add(counts, cost)
            for tag in sorted(
                {t.strip() for t in row.get("tags", "").split("|")} - {""}
            ):
                groups["tags"][tag].add(counts, cost)
        except ValueError as exc:
            if len(fields) != len(values):
                raise ValueError(f"第 {reader.line_num} 行列数不一致") from None
            raise ValueError(f"第 {reader.line_num} 行：{exc}") from None
    if not seen:
        raise ValueError("没有可核算的回复")
    return {
        "identity": "session+time+step (weak)" if weak else "session+message_id",
        "sessions": len({k[0] for k in seen}),
        "overall": overall.report(),
        **{k: {label: u.report() for label, u in g.items()} for k, g in groups.items()},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path, help="同币种、已脱敏的逐回复 CSV")
    args = parser.parse_args()
    try:
        with (
            args.csv.open(encoding="utf-8-sig", newline="") as source,
            localcontext() as context,
        ):
            context.prec = 60
            result = summarize(source)
    except (OSError, UnicodeError, csv.Error):
        parser.error("无法读取，请核对路径与 UTF-8 CSV 格式")
    except ValueError as exc:
        parser.error(str(exc))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
