#!/usr/bin/env python3
"""从根注册表派生 README 生成区与架构图计数，并校验这些派生物是否新鲜。

默认输出域表与计数句。--write 把生成区写回 README；--check 重新生成后与仓库内的
README 生成区、drawio 计数比对，发现过期即以非零状态退出；--write 同时同步索引；--with-tests 追加运行
仓库里的全部测试套件。派生规则只有这一份实现，校验不做第二套规则。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
README_NAME = "README.md"
DIAGRAM_NAME = "skill-domain-architecture.drawio"
REGISTRY_NAME = "skill-domain-mapping.yaml"
METHOD_SKILL = Path("method-router") / "SKILL.md"
COUNTED_DOMAIN = "method-router"
DOMAIN_TEXT_FIELDS = ("display_name", "responsibility", "entry_path", "routing_source")
REGISTRY_NAME_PATTERN = re.compile(r"[a-z0-9][a-z0-9-]*")

BEGIN_TEMPLATE = (
    "<!-- BEGIN GENERATED {name}：由 meta-skills/skill-registry/scripts/registry_view.py"
    " 生成，请勿手工编辑 -->"
)
END_TEMPLATE = "<!-- END GENERATED {name} -->"
DOMAINS_REGION = "registry_view:domains"
COUNTS_REGION = "registry_view:counts"

BUDGET = {
    "registry_bytes": 30000,
    "domain_route_bytes": 60000,  # 防回弹基线=当前最大值(method-router)；拆分后再收紧
    "leaf_skill_bytes": 12500,  # 棘轮基线=当前最大合规叶子；拆分大叶子后再收紧
}
# 历史超限叶子的棘轮豁免：只防新增，不阻塞存量；瘦身或拆分后从名单移除。
LEAF_BUDGET_EXEMPT = {
    "coding-standards/refactor-tdd",
    "code-review/code-smells",
    "code-review/solid-principles",
    "design/drawio-skill",
    "design/ui-ux-pro-max",
    "independent-tools/branch-manager",
    "independent-tools/obs-window-recording",
    "independent-tools/playwright-testing",
    "management/disk-space-manager",
    "meta-skills/agents-sync",
    "meta-skills/skill-creator",
    "method-router/pdca-tuning",
    "orchestration/auto-code-generator",
}

CARD_KEY = re.compile(r"<b>([a-z0-9-]+)</b>")
CARD_COUNT = re.compile(r"(\d+) 个子 Skill")
SECTION_TITLE = re.compile(r"([a-z][a-z0-9-]*)\s*·\s*(\d+)\s*$")
TOTAL_CARD = re.compile(r"(\d+) 个域 · (\d+) 个具体 Skill")
TOTAL_TITLE = re.compile(r"(\d+) 个领域到具体 Skill")
BLOCK_TABLE = re.compile(r"(?ms)^## 方法论块总览[^\n]*\n(.*?)(?=^## |\Z)")
BLOCK_ROW = re.compile(r"(?m)^\| \*\*.+\*\* [a-z_]+ \|")
TAG = re.compile(r"<[^>]+>")


def _discover(directory: str, pattern: str = "test_*.py") -> tuple[str, ...]:
    """用 unittest 发现并运行一个目录下的 Python 测试。"""
    return (
        sys.executable,
        "-m",
        "unittest",
        "discover",
        "-s",
        directory,
        "-p",
        pattern,
    )


TEST_COMMANDS = (
    _discover("tests"),
    ("node", "--test", "tests/qeda-req-cli.test.mjs"),
    (
        "node",
        "--test",
        "--test-concurrency=1",
        *(
            f"design/motion-showreel/scripts/test/{name}.test.mjs"
            for name in (
                "editor-layout", "editor-model", "editor-progress", "editor",
                "long", "narration-clock", "narration", "preview",
                "render-context", "starter", "tools",
            )
        ),
    ),
    _discover("code-review/tests"),
    _discover("design/tests"),
    _discover("design/ui-ux-pro-max/scripts/tests"),
    _discover("orchestration/auto-code-generator/tests", "test_auto_code_generator.py"),
    _discover("orchestration/tests"),
    _discover("management/dida-task-manager/tests"),
    ("node", "--test", "management/dida-task-manager/tests/gitea-brief.test.mjs"),
    ("node", "--test", "management/team-pipeline-manager/tests/pipeline.test.mjs"),
    _discover("management/disk-space-manager/tests"),
    _discover("management/workspace-organizer/tests"),
    ("node", "--test", "independent-tools/branch-manager/tools/pr-watch.test.mjs"),
    ("node", "--test", "independent-tools/qeda-schematic-login/scripts/login.test.mjs"),
    _discover("independent-tools/screenrecord-short-voiceover/tests"),
)
TEST_TIMEOUT_SECONDS = 600


def _domain_path(root: Path, domain: str, source: str) -> Path:
    """只接受领域内的相对路径，防止目录穿越或链接指向外部。"""
    parts = source.split("/")
    if (
        len(parts) < 2
        or parts[0] != domain
        or any(
            not re.fullmatch(r"[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*", part)
            for part in parts[1:]
        )
    ):
        raise ValueError(f"领域 {domain} 的路径无效：{source}")
    path = root / source
    if path.resolve() != path:
        raise ValueError(f"领域 {domain} 的链接路径越界：{source}")
    return path


def _load_catalog(root: Path, domain: str, config: dict) -> dict:
    """只允许读取本域的叶子清单，拒绝跨域、目录穿越和链接逃逸。"""
    source = f"{domain}/skills.json"
    if config.get("skills_source") != source or "skills" in config:
        raise ValueError(f"领域 {domain} 必须只用 skills_source 指向 {source}")
    path = _domain_path(root, domain, source)
    try:
        skills = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f"无法解析叶子清单 {source}：{error}") from error
    if not isinstance(skills, dict):
        raise ValueError(f"{source} 应为叶子对象")
    return skills


def load_registry(path: Path) -> dict:
    """展开各域清单，保持调用方读取 domains[领域]["skills"] 的契约。"""
    path = path.resolve()
    try:
        # 客户端可能用硬链接发布根表，其下的领域 Junction 仍指向权威仓库。
        if path.parent != ROOT and path.samefile(ROOT / REGISTRY_NAME):
            path = ROOT / REGISTRY_NAME
        registry = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f"无法解析根注册表 {path}：{error}") from error
    domains = registry.get("domains") if isinstance(registry, dict) else None
    if not isinstance(domains, dict) or not domains:
        raise ValueError("根注册表结构不完整：domains 应是非空对象")
    for name, config in domains.items():
        if not REGISTRY_NAME_PATTERN.fullmatch(name) or not isinstance(config, dict):
            raise ValueError(f"根注册表结构不完整：无效领域 {name}")
        if registry.get("version") == "2.0" or "skills_source" in config:
            config["skills"] = _load_catalog(path.parent, name, config)
        elif not isinstance(config.get("skills"), dict):
            raise ValueError(f"根注册表结构不完整：领域 {name} 缺少 skills 对象")
        source = config.get("skills_source", name)
        for leaf, entry in config["skills"].items():
            if not REGISTRY_NAME_PATTERN.fullmatch(leaf):
                raise ValueError(f"{source} 的叶子名称无效：{leaf}")
            _domain_path(path.parent, name, f"{name}/{leaf}/SKILL.md")
            aliases = entry.get("aliases") if isinstance(entry, dict) else None
            if not isinstance(aliases, list) or not all(
                isinstance(alias, str) and alias.strip() for alias in aliases
            ):
                raise ValueError(f"{source} 的 {leaf} 缺少有效的 aliases 列表")
        for field in DOMAIN_TEXT_FIELDS:
            if field in config and not isinstance(config[field], str):
                raise ValueError(
                    f"根注册表结构不完整：领域 {name} 的 {field} 应是字符串"
                )
        for field in ("entry_path", "routing_source"):
            if field in config:
                _domain_path(path.parent, name, config[field])
    return registry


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


def _diagram_cells(diagram_text: str) -> list[tuple[str, str, str, bool]]:
    """drawio 里的全部节点：标签、父节点编号、自身编号、是否为顶点。"""
    try:
        root = ET.fromstring(diagram_text)
    except ET.ParseError as error:
        raise ValueError(f"架构图不是合法的 XML：{error}") from error
    return [
        (
            cell.get("value") or "",
            cell.get("parent") or "",
            cell.get("id") or "",
            cell.get("vertex") == "1",
        )
        for cell in root.iter("mxCell")
    ]


def diagram_drift(diagram_text: str, counts: dict[str, int]) -> list[str]:
    """架构图与根注册表不一致之处；空列表表示一致。

    核对四处：领域卡片的「N 个子 Skill」、「领域到 Skill」页各领域容器的标题计数、
    这些容器里实际画出的叶子方框数，以及两处总数。没有子 Skill 的领域不出卡片，
    其余领域图中与注册表必须互相闭合；同一领域的卡片或容器重复出现且数字不同也会报出。
    """
    expected = {name: number for name, number in counts.items() if number > 0}
    wanted_card_total = (len(counts), sum(counts.values()))
    cells = _diagram_cells(diagram_text)
    boxes = Counter(parent for _, parent, _, vertex in cells if vertex)
    card_values: dict[str, list[int]] = {}
    section_values: dict[str, list[int]] = {}
    drawn: dict[str, int] = {}
    card_totals: list[tuple[int, int]] = []
    title_totals: list[int] = []

    for label, _, identifier, _ in cells:
        key, number = CARD_KEY.search(label), CARD_COUNT.search(label)
        if key and number:
            card_values.setdefault(key.group(1), []).append(int(number.group(1)))
        plain = TAG.sub(" ", label).strip()
        title = SECTION_TITLE.search(plain)
        if title:
            section_values.setdefault(title.group(1), []).append(int(title.group(2)))
            drawn[title.group(1)] = boxes[identifier]
        card_totals += [(int(a), int(b)) for a, b in TOTAL_CARD.findall(plain)]
        title_totals += [int(n) for n in TOTAL_TITLE.findall(plain)]

    drift = []
    cards = {name: found[-1] for name, found in card_values.items()}
    sections = {name: found[-1] for name, found in section_values.items()}
    for kind, values in (("领域卡片", card_values), ("Skill 页标题", section_values)):
        conflicting = {
            name: found for name, found in values.items() if len(set(found)) > 1
        }
        if conflicting:
            drift.append(f"drawio 里重复出现的{kind}数字不一致：{conflicting}")
        actual = cards if kind == "领域卡片" else sections
        if actual != expected:
            drift.append(
                f"drawio 的{kind}计数与根注册表不一致：图中 {actual}，注册表 {expected}"
            )
    mismatched = "；".join(
        f"{name} 标题写 {number} 个、画出 {drawn[name]} 个方框"
        for name, number in sorted(sections.items())
        if drawn[name] != number
    )
    if mismatched:
        drift.append(
            f"drawio 的「领域到 Skill」页里标题计数与叶子方框数不一致：{mismatched}"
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
        root / config["skills_source"]
        for config in registry["domains"].values()
        if "skills_source" in config
    ]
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


def budget_drift(root: Path, registry: dict) -> list[str]:
    """上下文体积预算：常驻层与路由层不得回弹膨胀。"""
    drift: list[str] = []
    registry_path = root / REGISTRY_NAME
    size = registry_path.stat().st_size
    if size > BUDGET["registry_bytes"]:
        drift.append(f"根注册表 {size} 字节，超过预算 {BUDGET['registry_bytes']} 字节")
    for name, config in registry["domains"].items():
        # 路由层 = 领域入口 + 路由源；入口即路由的域只算一次。
        route_paths = [config["entry_path"]]
        routing_source = config["routing_source"]
        if routing_source != config["entry_path"]:
            route_paths.append(routing_source)
        route_size = sum((root / path).stat().st_size for path in route_paths)
        if route_size > BUDGET["domain_route_bytes"]:
            drift.append(
                f"领域 {name} 路由层 {route_size} 字节，"
                f"超过预算 {BUDGET['domain_route_bytes']} 字节"
            )
    for name, config in registry["domains"].items():
        for leaf, body in (config.get("skills") or {}).items():
            if f"{name}/{leaf}" in LEAF_BUDGET_EXEMPT:
                continue
            leaf_path = root / name / leaf / "SKILL.md"
            leaf_size = leaf_path.stat().st_size
            if leaf_size > BUDGET["leaf_skill_bytes"]:
                drift.append(
                    f"叶子 {name}/{leaf} {leaf_size} 字节，"
                    f"超过预算 {BUDGET['leaf_skill_bytes']} 字节"
                )
    return drift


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
        *budget_drift(root, registry),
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


def sync_index(root: Path) -> bool:
    """由索引器处理凭据、增量向量化与便携库更新。"""
    script = root / "meta-skills/skill-indexer/scripts/skill_index.py"
    try:
        completed = subprocess.run(
            [sys.executable, "-X", "utf8", str(script), "sync"],
            cwd=root,
            check=False,
            timeout=600,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f"无法完成索引同步（{type(error).__name__}）", file=sys.stderr)
        return False
    return completed.returncode == 0


def covered_test_targets(commands: tuple = TEST_COMMANDS) -> set[str]:
    """这些命令各自覆盖的测试目录或测试文件，用仓库相对路径表示。"""
    targets: set[str] = set()
    for command in commands:
        if "-s" in command:
            targets.add(command[command.index("-s") + 1])
        targets.update(arg for arg in command if arg.endswith(".test.mjs"))
    return targets


def tracked_test_targets(root: Path = ROOT) -> set[str] | None:
    """受跟踪的测试文件所在的目录（Python）或文件本身（Node）。

    只认 test_*.py 与 *.test.mjs 两种命名，只看受跟踪的文件：新测试一入库，守卫测试
    就要求它被 TEST_COMMANDS 覆盖。取不到清单时返回 None，即不在 git 检出里，
    或本机没有 git。
    """
    try:
        completed = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z"], capture_output=True, check=False
        )
    except OSError:
        return None
    if completed.returncode != 0:
        return None
    targets: set[str] = set()
    for name in completed.stdout.decode("utf-8").split("\0"):
        path = Path(name)
        if path.name.startswith("test_") and path.suffix == ".py":
            targets.add(path.parent.as_posix())
        elif path.name.endswith(".test.mjs"):
            targets.add(path.as_posix())
    return targets


def _child_env() -> dict[str, str] | None:
    """输出被管道或代理捕获时，让子进程也用 UTF-8，整份输出才只有一种编码。

    无法编码的字符写成反斜杠转义，与父进程及 Python 的 stderr 一致，输出始终是合法的
    UTF-8。只改标准流，不动子进程读写文件的默认编码：套件的成败不随输出被谁捕获而变。
    """
    if sys.stdout.isatty() and sys.stderr.isatty():
        return None
    return {**os.environ, "PYTHONIOENCODING": "utf-8:backslashreplace"}


def run_test_suites(root: Path) -> int:
    """逐条运行仓库里的测试套件，返回失败的套件数。"""
    failed = 0
    for index, command in enumerate(TEST_COMMANDS, start=1):
        name = " ".join(command[1:])
        try:
            completed = subprocess.run(
                command,
                cwd=root,
                check=False,
                timeout=TEST_TIMEOUT_SECONDS,
                env=_child_env(),
            )
        except subprocess.TimeoutExpired:
            print(
                f"[{index}/{len(TEST_COMMANDS)}] 失败：{name}"
                f"（超过 {TEST_TIMEOUT_SECONDS} 秒未结束）",
                file=sys.stderr,
            )
            failed += 1
            continue
        except OSError as error:
            raise OSError(f"无法启动 {name}：{error}") from error
        failed += completed.returncode != 0
        status = "通过" if completed.returncode == 0 else "失败"
        print(f"[{index}/{len(TEST_COMMANDS)}] {status}：{name}", file=sys.stderr)
    return failed


def _describe(error: BaseException) -> str:
    """把缺字段这类异常转成能读懂的说明。"""
    if isinstance(error, KeyError):
        return f"根注册表的领域条目缺少字段 {error}"
    return str(error)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="根注册表派生物的生成与校验")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--write", action="store_true", help="更新 README 并同步检索索引")
    mode.add_argument(
        "--check", action="store_true", help="校验 README 生成区与 drawio 计数"
    )
    parser.add_argument(
        "--with-tests", action="store_true", help="同时运行仓库里的测试套件"
    )
    parser.add_argument("--root", type=Path, default=ROOT, help="仓库根目录")
    args = parser.parse_args(argv)
    root = args.root.resolve()
    # 输出被管道、重定向或代理捕获时固定用 UTF-8：Windows 默认按本地代码页编码，中文提示
    # 会变成乱码。控制台保持本地代码页；代码页以外的字符也不让输出中断。
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(
                encoding=None if stream.isatty() else "utf-8", errors="backslashreplace"
            )

    if args.write:
        try:
            write_readme(root)
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(f"无法写入 README：{_describe(error)}", file=sys.stderr)
            return 1
        if root == ROOT and not sync_index(root):
            print("README 已更新，索引同步未完成，请按 skill-indexer 提示处理", file=sys.stderr)
            return 1
        if not args.with_tests:
            print("已更新 README 的生成区")
            return 0

    if args.check or args.with_tests:
        try:
            drift = collect_drift(root)
        except (OSError, ValueError, KeyError, TypeError) as error:
            print(f"无法完成校验：{_describe(error)}", file=sys.stderr)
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
        if args.write:
            print("已更新 README 的生成区")
        return 0

    registry = load_registry(root / REGISTRY_NAME)
    blocks = method_block_count((root / METHOD_SKILL).read_text(encoding="utf-8"))
    for lines in expected_regions(registry, blocks).values():
        print("\n".join(lines))
    return 0


if __name__ == "__main__":
    sys.exit(main())
