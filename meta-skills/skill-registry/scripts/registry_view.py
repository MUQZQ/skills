#!/usr/bin/env python3
"""从根注册表派生 README 生成区与架构图计数，并校验这些派生物是否新鲜。

默认输出域表与计数句。--write 把生成区写回 README；--check 重新生成后与仓库内的
README 生成区、drawio 计数比对，发现过期即以非零状态退出；再加 --with-tests
会追加运行仓库契约测试。派生规则只有这一份实现，校验不做第二套规则。
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from html import unescape
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
README_NAME = "README.md"
DIAGRAM_NAME = "skill-domain-architecture.drawio"
REGISTRY_NAME = "skill-domain-mapping.yaml"
METHOD_SKILL = Path("method-router") / "SKILL.md"
COUNTED_DOMAIN = "method-router"

BEGIN_TEMPLATE = (
    "<!-- BEGIN GENERATED {name}：由 meta-skills/skill-registry/scripts/registry_view.py"
    " 生成，请勿手工编辑 -->"
)
END_TEMPLATE = "<!-- END GENERATED {name} -->"
DOMAINS_REGION = "registry_view:domains"
COUNTS_REGION = "registry_view:counts"

CARD_KEY = re.compile(r"<b>([a-z0-9-]+)</b>")
CARD_COUNT = re.compile(r"(\d+) 个子 Skill")
SECTION_TITLE = re.compile(r"([a-z][a-z0-9-]*)\s*·\s*(\d+)\s*$")
TOTAL_CARD = re.compile(r"(\d+) 个域 · (\d+) 个具体 Skill")
TOTAL_TITLE = re.compile(r"(\d+) 个领域到具体 Skill")
BLOCK_TABLE = re.compile(r"(?ms)^## 方法论块总览[^\n]*\n(.*?)(?=^## |\Z)")
BLOCK_ROW = re.compile(r"(?m)^\| \*\*.+\*\* [a-z_]+ \|")
TAG = re.compile(r"<[^>]+>")

TEST_COMMANDS = (
    (
        sys.executable,
        "-m",
        "unittest",
        "tests.test_skill_repository_layout",
        "tests.test_additional_skill_domains",
    ),
    (sys.executable, "-m", "unittest", "tests.test_method_router_contract"),
    (
        sys.executable,
        "-m",
        "unittest",
        "discover",
        "-s",
        "design/tests",
        "-p",
        "test_*.py",
    ),
    (
        sys.executable,
        "-m",
        "unittest",
        "discover",
        "-s",
        "orchestration/auto-code-generator/tests",
        "-p",
        "test_auto_code_generator.py",
    ),
    ("node", "--test", "independent-tools/branch-manager/tools/pr-watch.test.mjs"),
    (
        sys.executable,
        "-m",
        "unittest",
        "discover",
        "-s",
        "independent-tools/screenrecord-short-voiceover/tests",
        "-p",
        "test_*.py",
    ),
)
TEST_TIMEOUT_SECONDS = 600


def load_registry(path: Path) -> dict:
    """读取根注册表；它是 JSON 内容，解析失败时给出明确错误。"""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError(f"无法解析根注册表 {path}：{error}") from error


def domain_counts(registry: dict) -> dict[str, int]:
    """各领域的注册 Skill 数，顺序与根注册表一致。"""
    return {name: len(config["skills"]) for name, config in registry["domains"].items()}


def render_domain_table(registry: dict) -> list[str]:
    """README「路由结构」里的领域表，内容全部取自根注册表。"""
    lines = ["| 领域 | 目录 | 职责 |", "|------|------|------|"]
    for config in registry["domains"].values():
        directory = config["entry_path"].split("/", 1)[0]
        responsibility = config["responsibility"].replace("|", "\\|")
        lines.append(
            f"| {config['display_name']} | `{directory}/` | {responsibility} |"
        )
    return lines


def method_block_count(method_text: str) -> int:
    """method-router 文档「方法论块总览」表里的功能块行数。"""
    match = BLOCK_TABLE.search(method_text)
    if match is None:
        raise ValueError("method-router/SKILL.md 缺少「方法论块总览」一节")
    rows = len(BLOCK_ROW.findall(match.group(1)))
    if not rows:
        raise ValueError(
            "method-router/SKILL.md 的「方法论块总览」表里没有识别到功能块"
        )
    return rows


def render_count_sentence(registry: dict, blocks: int) -> list[str]:
    """README 里的计数句；数字全部来自根注册表和功能块表。"""
    counts = domain_counts(registry)
    if COUNTED_DOMAIN not in counts:
        raise ValueError(f"根注册表缺少 {COUNTED_DOMAIN} 领域")
    sentence = (
        f"当前根注册表包含 {len(counts)} 个领域、{sum(counts.values())} 个注册 Skill；"
        f"其中 `{COUNTED_DOMAIN}` 注册 {counts[COUNTED_DOMAIN]} 个方法论 Skill，"
        f"按 {blocks} 个功能块组织。"
    )
    return [sentence]


def expected_regions(registry: dict, blocks: int) -> dict[str, list[str]]:
    """README 中每个生成区应有的内容。"""
    return {
        DOMAINS_REGION: render_domain_table(registry),
        COUNTS_REGION: render_count_sentence(registry, blocks),
    }


def _region_bounds(text: str, name: str) -> tuple[int, int] | None:
    """生成区正文在文本中的起止位置；缺少起止标记时返回 None。"""
    begin = re.search(rf"(?m)^{re.escape(BEGIN_TEMPLATE.format(name=name))}\n", text)
    end = re.search(rf"(?m)^{re.escape(END_TEMPLATE.format(name=name))}(?:\n|$)", text)
    if begin is None or end is None or end.start() < begin.end():
        return None
    return begin.end(), end.start()


def current_region(text: str, name: str) -> str | None:
    """取出 Markdown 文本里一个生成区的现有内容；缺少起止标记时返回 None。"""
    bounds = _region_bounds(text, name)
    if bounds is None:
        return None
    return text[bounds[0] : bounds[1]].rstrip("\n")


def write_region(text: str, name: str, body_lines: list[str]) -> str:
    """把生成区替换成新内容，起止标记之外的文本保持不变。"""
    bounds = _region_bounds(text, name)
    if bounds is None:
        raise ValueError(f"README 缺少生成区 {name} 的起止标记")
    # 正文后留一个空行，表格和段落才在结束标记前干净地收尾。
    body = "\n".join(body_lines) + "\n\n"
    return text[: bounds[0]] + body + text[bounds[1] :]


def readme_drift(readme_text: str, registry: dict, blocks: int) -> list[str]:
    """README 生成区与根注册表不一致之处；空列表表示一致。"""
    drift = []
    for name, lines in expected_regions(registry, blocks).items():
        actual = current_region(readme_text, name)
        if actual is None:
            drift.append(f"README 缺少生成区 {name} 的起止标记")
        elif actual.split("\n") != lines:
            drift.append(f"README 生成区 {name} 与根注册表不一致")
    return drift


def _diagram_labels(diagram_text: str) -> list[str]:
    """drawio 里所有未压缩的 value 属性，按 HTML 实体还原。"""
    return [unescape(value) for value in re.findall(r'value="([^"]*)"', diagram_text)]


def diagram_drift(diagram_text: str, counts: dict[str, int]) -> list[str]:
    """架构图计数与根注册表不一致之处；空列表表示一致。

    核对三处：领域卡片的「N 个子 Skill」、「领域到 Skill」页各领域标题的计数，
    以及两处总数。没有子 Skill 的领域不出卡片，其余领域图中与注册表必须互相闭合。
    """
    expected = {name: number for name, number in counts.items() if number > 0}
    wanted_card_total = (len(counts), sum(counts.values()))
    cards: dict[str, int] = {}
    sections: dict[str, int] = {}
    card_totals: list[tuple[int, int]] = []
    title_totals: list[int] = []

    for label in _diagram_labels(diagram_text):
        key, count = CARD_KEY.search(label), CARD_COUNT.search(label)
        if key and count:
            cards[key.group(1)] = int(count.group(1))
        plain = TAG.sub(" ", label).strip()
        title = SECTION_TITLE.search(plain)
        if title:
            sections[title.group(1)] = int(title.group(2))
        card_totals += [(int(a), int(b)) for a, b in TOTAL_CARD.findall(plain)]
        title_totals += [int(n) for n in TOTAL_TITLE.findall(plain)]

    drift = []
    for kind, actual in (("领域卡片", cards), ("Skill 页标题", sections)):
        if actual != expected:
            drift.append(
                f"drawio 的{kind}计数与根注册表不一致：图中 {actual}，注册表 {expected}"
            )
    if not card_totals or any(item != wanted_card_total for item in card_totals):
        drift.append(
            f"drawio 的领域卡片总数与根注册表不一致："
            f"图中 {card_totals}，注册表 [{wanted_card_total}]"
        )
    if not title_totals or any(number != len(counts) for number in title_totals):
        drift.append(
            f"drawio 的 Skill 页标题领域数与根注册表不一致："
            f"图中 {title_totals}，注册表 [{len(counts)}]"
        )
    return drift


def newline_drift(root: Path, registry: dict) -> list[str]:
    """注册表与各域映射文件须保留文件末尾换行。"""
    sources = [root / REGISTRY_NAME]
    sources += [
        root / config["routing_source"]
        for config in registry["domains"].values()
        if config["routing_source"].endswith("mapping.yaml")
    ]
    return [
        f"{path.relative_to(root).as_posix()} 缺少文件末尾换行"
        for path in sources
        if not path.read_bytes().endswith(b"\n")
    ]


def collect_drift(root: Path = ROOT) -> list[str]:
    """仓库内全部派生物相对根注册表的过期项；空列表表示一致。"""
    registry = load_registry(root / REGISTRY_NAME)
    readme = (root / README_NAME).read_text(encoding="utf-8")
    blocks = method_block_count((root / METHOD_SKILL).read_text(encoding="utf-8"))
    diagram = (root / DIAGRAM_NAME).read_text(encoding="utf-8")
    return [
        *readme_drift(readme, registry, blocks),
        *diagram_drift(diagram, domain_counts(registry)),
        *newline_drift(root, registry),
    ]


def write_readme(root: Path = ROOT) -> None:
    """把两个生成区写回 README，保留文件原有的换行风格。"""
    path = root / README_NAME
    raw = path.read_bytes()
    newline = "\r\n" if b"\r\n" in raw else "\n"
    text = raw.decode("utf-8").replace("\r\n", "\n")
    registry = load_registry(root / REGISTRY_NAME)
    blocks = method_block_count((root / METHOD_SKILL).read_text(encoding="utf-8"))
    for name, lines in expected_regions(registry, blocks).items():
        text = write_region(text, name, lines)
    with path.open("w", encoding="utf-8", newline="") as handle:
        handle.write(text.replace("\n", newline))


def run_test_suites(root: Path) -> int:
    """逐条运行仓库契约测试，返回失败的套件数。"""
    failed = 0
    for index, command in enumerate(TEST_COMMANDS, start=1):
        name = " ".join(command[1:])
        try:
            completed = subprocess.run(
                command, cwd=root, check=False, timeout=TEST_TIMEOUT_SECONDS
            )
        except subprocess.TimeoutExpired:
            print(
                f"[{index}/{len(TEST_COMMANDS)}] 失败：{name}"
                f"（超过 {TEST_TIMEOUT_SECONDS} 秒未结束）",
                file=sys.stderr,
            )
            failed += 1
            continue
        failed += completed.returncode != 0
        status = "通过" if completed.returncode == 0 else "失败"
        print(f"[{index}/{len(TEST_COMMANDS)}] {status}：{name}", file=sys.stderr)
    return failed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="根注册表派生物的生成与校验")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="把生成区写回 README")
    mode.add_argument(
        "--check", action="store_true", help="校验 README 生成区与 drawio 计数"
    )
    parser.add_argument(
        "--with-tests", action="store_true", help="同时运行仓库契约测试"
    )
    parser.add_argument("--root", type=Path, default=ROOT, help="仓库根目录")
    args = parser.parse_args(argv)
    root = args.root.resolve()
    # Windows 管道默认按本地代码页编码；注册表里出现代码页以外的字符时，不因输出而中断校验。
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")

    if args.write:
        try:
            write_readme(root)
        except (OSError, ValueError) as error:
            print(f"无法写入 README：{error}", file=sys.stderr)
            return 1
        print("已更新 README 的生成区")
        return 0

    if args.check or args.with_tests:
        try:
            drift = collect_drift(root)
        except (OSError, ValueError) as error:
            print(f"无法完成校验：{error}", file=sys.stderr)
            return 1
        for item in drift:
            print(item, file=sys.stderr)
        if drift:
            print(
                "派生物已过期：运行 registry_view.py --write，并同步 drawio 中的计数",
                file=sys.stderr,
            )
            return 1
        print("派生物与根注册表一致")
        if args.with_tests:
            try:
                failed = run_test_suites(root)
            except OSError as error:
                print(f"无法运行测试套件：{error}", file=sys.stderr)
                return 1
            if failed:
                print(f"{failed} 个测试套件失败", file=sys.stderr)
                return 1
        return 0

    registry = load_registry(root / REGISTRY_NAME)
    blocks = method_block_count((root / METHOD_SKILL).read_text(encoding="utf-8"))
    for lines in expected_regions(registry, blocks).values():
        print("\n".join(lines))
    return 0


if __name__ == "__main__":
    sys.exit(main())
