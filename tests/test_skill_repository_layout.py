#!/usr/bin/env python3
"""Repository Skills must follow AGENTS -> domain Skill -> child Skill."""

import contextlib
import importlib.util
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
CONSUMERS = (
    Path.home() / ".codex" / "skills",
    Path.home() / ".claude" / "skills",
    Path.home() / ".config" / "opencode" / "skills",
    Path.home() / ".zcode" / "skills",
    Path.home() / ".pi" / "agent" / "skills",
    Path.home() / ".workbuddy" / "skills",
    Path.home() / ".codebuddy" / "skills",
)


def is_linked_worktree() -> bool:
    """并行工作树的 .git 是文件；客户端的领域 Junction 只指向主检出。"""
    return (ROOT / ".git").is_file()


DIAGRAM_PATH = ROOT / "skill-domain-architecture.drawio"
REGISTRY_VIEW_PATH = (
    ROOT / "meta-skills" / "skill-registry" / "scripts" / "registry_view.py"
)


def load_registry_view():
    """按文件路径加载登记器脚本，让契约测试与它共用同一份派生规则。"""
    spec = importlib.util.spec_from_file_location("registry_view", REGISTRY_VIEW_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


ROOT_MAPPING_DATA = load_registry_view().load_registry(
    ROOT / "skill-domain-mapping.yaml"
)
DOMAIN_CHILDREN = {
    domain: set(config["skills"])
    for domain, config in ROOT_MAPPING_DATA["domains"].items()
}
ROOT_SKILLS = set(DOMAIN_CHILDREN)
MOVED_CHILDREN = {
    child: domain for domain, children in DOMAIN_CHILDREN.items() for child in children
}


def copy_repository_inputs(view, root: Path) -> None:
    """把校验会读到的几个文件按原样复制到临时目录，注册表和 README 除外。"""
    relatives = [
        view.METHOD_SKILL,
        view.DIAGRAM_NAME,
    ]
    for config in ROOT_MAPPING_DATA["domains"].values():
        relatives.append(config["entry_path"])
        relatives.append(config["skills_source"])
        if config["routing_source"].endswith("mapping.yaml"):
            relatives.append(config["routing_source"])
        for leaf in config["skills"]:
            relatives.append(f"{config['entry_path'].split('/', 1)[0]}/{leaf}/SKILL.md")
    for relative in relatives:
        (root / relative).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / relative, root / relative)


def readme_with_empty_regions(view) -> str:
    """只带两个空生成区的 README，等着被 --write 填充。"""
    lines = []
    for name in (view.DOMAINS_REGION, view.COUNTS_REGION):
        lines += [
            view.BEGIN_TEMPLATE.format(name=name),
            view.END_TEMPLATE.format(name=name),
        ]
    return "\n".join(lines) + "\n"


def fake_test_runner(outcomes: dict[str, object], timeouts: list[int]):
    """代替 subprocess.run：按命令末尾那段代码决定结果，不真的启动进程。"""

    def run(command, cwd, check, timeout, env=None):
        timeouts.append(timeout)
        outcome = outcomes[command[-1]]
        if isinstance(outcome, BaseException):
            raise outcome
        return subprocess.CompletedProcess(command, outcome)

    return run


class SkillRepositoryLayoutContractTest(unittest.TestCase):
    def test_registry_loader_preserves_leaf_order_aliases_and_empty_domains(self):
        view = load_registry_view()
        skills = {"zulu": {"aliases": ["索引", "查询"]}, "alpha": {"aliases": ["登记"]}}
        data = {"domains": {"example": {"skills": skills}, "empty": {"skills": {}}}}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / view.REGISTRY_NAME
            path.write_text(json.dumps(data), encoding="utf-8")
            registry = view.load_registry(path)
        self.assertEqual(data, registry)
        self.assertEqual(
            ["zulu", "alpha"], list(registry["domains"]["example"]["skills"])
        )
        self.assertEqual({"example": 2, "empty": 0}, view.domain_counts(registry))

    def test_root_contains_only_domain_or_independent_skills(self) -> None:
        actual = {
            path.name
            for path in ROOT.iterdir()
            if path.is_dir() and (path / "SKILL.md").is_file()
        }
        self.assertEqual(ROOT_SKILLS, actual)

    def test_every_domain_child_is_physically_nested(self) -> None:
        for domain, children in DOMAIN_CHILDREN.items():
            for child in children:
                with self.subTest(domain=domain, child=child):
                    self.assertTrue((ROOT / domain / child / "SKILL.md").is_file())

    def test_moved_children_have_no_root_duplicates(self) -> None:
        for child in MOVED_CHILDREN:
            with self.subTest(child=child):
                self.assertFalse((ROOT / child).exists())

    @unittest.skipIf(
        is_linked_worktree(), "工作树不是客户端的发布源，消费者检查只在主检出成立"
    )
    def test_consumers_expose_domains_without_child_aliases(self) -> None:
        aliases = set(MOVED_CHILDREN) | {"refactor-tdd"}
        for consumer in CONSUMERS:
            with self.subTest(consumer=consumer):
                if not consumer.exists():
                    self.skipTest("客户端未安装")
            if not consumer.exists():
                continue
            registry_copy = consumer / "skill-domain-mapping.yaml"
            self.assertTrue(registry_copy.is_file())
            self.assertTrue(
                os.path.samefile(ROOT / "skill-domain-mapping.yaml", registry_copy)
            )
            self.assertEqual(
                ROOT_MAPPING_DATA, load_registry_view().load_registry(registry_copy)
            )
            self.assertEqual(
                (ROOT / "skill-domain-mapping.yaml").read_text(encoding="utf-8"),
                registry_copy.read_text(encoding="utf-8"),
            )
            for domain, children in DOMAIN_CHILDREN.items():
                with self.subTest(consumer=consumer, domain=domain):
                    self.assertTrue((consumer / domain / "SKILL.md").is_file())
                    self.assertTrue(os.path.isjunction(consumer / domain))
                    self.assertEqual(
                        (ROOT / domain).resolve(), (consumer / domain).resolve()
                    )
                for child in children:
                    with self.subTest(consumer=consumer, domain=domain, child=child):
                        self.assertTrue(
                            (consumer / domain / child / "SKILL.md").is_file()
                        )
            for alias in aliases:
                with self.subTest(consumer=consumer, alias=alias):
                    self.assertFalse(os.path.lexists(consumer / alias))

    def test_root_registry_owns_nested_paths(self) -> None:
        registry = json.loads(
            (ROOT / "skill-domain-mapping.yaml").read_text(encoding="utf-8")
        )
        self.assertEqual("2.0", registry["version"])
        for domain, children in DOMAIN_CHILDREN.items():
            config = registry["domains"][domain]
            self.assertNotIn("skills", config)
            self.assertEqual(f"{domain}/skills.json", config["skills_source"])
            catalog = json.loads(
                (ROOT / config["skills_source"]).read_text(encoding="utf-8")
            )
            self.assertEqual(catalog, ROOT_MAPPING_DATA["domains"][domain]["skills"])
            for child in children:
                with self.subTest(domain=domain, child=child):
                    # 叶子路径由 <领域>/<叶子>/SKILL.md 约定推导，注册表不再保存 path
                    skill_path = ROOT / domain / child / "SKILL.md"
                    self.assertTrue(skill_path.is_file())

        for relative_path in (
            "design/references/design-mapping.yaml",
            "method-router/references/method-mapping.yaml",
        ):
            content = (ROOT / relative_path).read_text(encoding="utf-8")
            self.assertNotIn("skill_path:", content)
            self.assertNotRegex(content, r"(?m)^\s*path:\s*")

    def test_agents_references_single_repository_mapping(self) -> None:
        agents = (ROOT / "AGENTS.md").read_text(encoding="utf-8")
        self.assertIn("skill-domain-mapping.yaml", agents)
        self.assertNotIn("| 代码审查 | `code-review` |", agents)
        for duplicated_section in (
            "## 全流程自动化",
            "## 共享执行 Provider（非 Skill）",
            "## 代码质量",
            "## 设计能力",
            "## 分支与同步",
            "## 方法论体系",
        ):
            self.assertNotIn(duplicated_section, agents)
        self.assertTrue(ROOT_MAPPING_DATA["source_of_truth"])

    def test_active_skill_registry_has_unique_names(self) -> None:
        paths = [ROOT / name / "SKILL.md" for name in ROOT_SKILLS]
        paths.extend(
            ROOT / domain / child / "SKILL.md"
            for domain, children in DOMAIN_CHILDREN.items()
            for child in children
        )
        names = []
        for path in paths:
            match = re.search(
                r"(?m)^name:\s*([^\r\n]+)", path.read_text(encoding="utf-8")
            )
            self.assertIsNotNone(match, path)
            names.append(match.group(1).strip())

        self.assertEqual(len(names), len(set(names)))
        self.assertTrue(
            all("auto-code-generator-workspace" not in str(path) for path in paths)
        )

    def test_published_trees_contain_only_registered_skill_entries(self) -> None:
        expected = {ROOT / domain / "SKILL.md" for domain in ROOT_SKILLS}
        expected.update(
            ROOT / domain_name / leaf / "SKILL.md"
            for domain_name, config in ROOT_MAPPING_DATA["domains"].items()
            for leaf in config["skills"]
        )
        actual = {
            path for domain in ROOT_SKILLS for path in (ROOT / domain).rglob("SKILL.md")
        }
        self.assertEqual(expected, actual, "发布目录泄露评估快照或未注册入口")

    @unittest.skipUnless(os.name == "nt" and shutil.which("pwsh"), "仅 Windows 硬链接")
    def test_sync_rejects_equal_content_from_a_different_hardlink_group(self) -> None:
        sync = (ROOT / "meta-skills/agents-sync/SKILL.md").read_text(encoding="utf-8")
        section = sync.split("### 步骤 2：", 1)[1].split("### 步骤 3：", 1)[0]
        check = section.split("$item = Get-Item", 1)[1].split("```", 1)[0]
        check = "$item = Get-Item" + check
        with tempfile.TemporaryDirectory(prefix="ccs-link-test-") as directory:
            base = Path(directory)
            source = base / "source.md"
            other = base / "other.md"
            source.write_text("相同内容", encoding="utf-8")
            other.write_bytes(source.read_bytes())
            wrong = base / "wrong.md"
            correct = base / "correct.md"
            os.link(other, wrong)
            os.link(source, correct)
            for target, expected in ((correct, "ok"), (wrong, "stale-link")):
                with self.subTest(target=target.name):
                    command = (
                        "[Console]::OutputEncoding=[Text.UTF8Encoding]::new();"
                        + "$source='"
                        + str(source).replace("'", "''")
                        + "';"
                        + "$target='"
                        + str(target).replace("'", "''")
                        + "';"
                        + check
                    )
                    result = subprocess.run(
                        ["pwsh", "-NoProfile", "-NonInteractive", "-Command", command],
                        capture_output=True,
                        encoding="utf-8",
                        timeout=30,
                        check=True,
                    )
                    self.assertEqual(expected, result.stdout.strip())

    def test_root_mapping_describes_every_child_skill(self) -> None:
        registered_names = []
        for domain, children in DOMAIN_CHILDREN.items():
            for directory_name in children:
                with self.subTest(domain=domain, skill=directory_name):
                    skill_path = ROOT / domain / directory_name / "SKILL.md"
                    self.assertTrue(skill_path.read_bytes().startswith(b"---"))
                    frontmatter_name = re.search(
                        r"(?m)^name:\s*([^\r\n]+)",
                        skill_path.read_text(encoding="utf-8"),
                    )
                    self.assertIsNotNone(frontmatter_name)
                    self.assertEqual(directory_name, frontmatter_name.group(1).strip())
                    registered_names.append(directory_name)
        self.assertEqual(len(registered_names), len(set(registered_names)))

    def test_method_router_supports_blank_slate_discovery(self) -> None:
        method_skills = ROOT_MAPPING_DATA["domains"]["method-router"]["skills"]
        self.assertIn("discovery-sprint", method_skills)

        skill_path = ROOT / "method-router" / "discovery-sprint" / "SKILL.md"
        skill_text = skill_path.read_text(encoding="utf-8")
        for required_text in (
            "完全初始",
            "事实 / 推断 / 假设",
            "来源",
            "头脑风暴",
            "首个可验证实验",
        ):
            with self.subTest(required_text=required_text):
                self.assertIn(required_text, skill_text)

        method_mapping = (
            ROOT / "method-router" / "references" / "method-mapping.yaml"
        ).read_text(encoding="utf-8")
        self.assertIn("scope: blank_slate", method_mapping)
        self.assertIn("skill_name: discovery-sprint", method_mapping)

    def test_literary_creation_supports_novel_topic_discovery(self) -> None:
        literary_skills = ROOT_MAPPING_DATA["domains"]["literary-creation"]["skills"]
        self.assertIn("novel-topic-discovery", literary_skills)

        skill_path = ROOT / "literary-creation" / "novel-topic-discovery" / "SKILL.md"
        skill_text = skill_path.read_text(encoding="utf-8")
        for required_text in (
            "10—15个",
            "四层相似风险扫描",
            "短视频实验",
            "不承诺",
            "不写正文",
        ):
            with self.subTest(required_text=required_text):
                self.assertIn(required_text, skill_text)

        literary_mapping = json.loads(
            (
                ROOT
                / "literary-creation"
                / "references"
                / "literary-creation-mapping.yaml"
            ).read_text(encoding="utf-8")
        )
        self.assertIn("novel-topic-discovery", literary_mapping["routes"])
        self.assertEqual(
            "novel-topic-discovery",
            literary_mapping["routes"]["novel-topic-discovery"]["skill_name"],
        )

    def test_repository_readme_owns_repository_specific_guidance(self) -> None:
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("AGENTS.md", readme)
        self.assertIn("通用约束", readme)
        self.assertIn("skill-domain-mapping.yaml", readme)
        self.assertIn("skill-domain-architecture.drawio", readme)
        self.assertIn("agents-sync", readme)

    def test_routing_authority_scopes_are_explicit(self) -> None:
        root_mapping = json.loads(
            (ROOT / "skill-domain-mapping.yaml").read_text(encoding="utf-8")
        )
        self.assertEqual(
            "repository_registry_and_paths", root_mapping["authority_scope"]
        )
        for path in (
            ROOT / "meta-skills" / "references" / "meta-skill-mapping.yaml",
            ROOT / "independent-tools" / "references" / "tool-mapping.yaml",
            ROOT / "orchestration" / "references" / "orchestration-mapping.yaml",
        ):
            mapping = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual("domain_intent_routing", mapping["authority_scope"])
            self.assertEqual(
                "../../skill-domain-mapping.yaml", mapping["registry_source"]
            )
            for route in mapping["routes"].values():
                self.assertIn("skill_name", route)
                self.assertNotIn("skill_path", route)

    def test_sync_and_router_documents_preserve_safe_dynamic_resolution(self) -> None:
        sync = (ROOT / "meta-skills" / "agents-sync" / "SKILL.md").read_text(
            encoding="utf-8"
        )
        self.assertNotIn("$PSScriptRoot", sync)
        self.assertNotIn("Remove-Item -LiteralPath $target -Recurse -Force", sync)
        self.assertIn("Move-Item", sync)
        self.assertIn('LinkType -ne "Junction"', sync)
        self.assertIn("skill-domain-mapping.yaml", sync)
        self.assertIn("ConvertFrom-Json", sync)
        self.assertNotIn("Get-ChildItem $srcRoot -Directory", sync)
        self.assertIn("$allowedRoots", sync)
        self.assertIn("[Guid]::NewGuid()", sync)
        self.assertNotIn("Remove-Item $target", sync)
        self.assertIn('$domainEntry.LinkType -eq "Junction"', sync)
        self.assertIn("Split-Path $domainSource -Parent", sync)
        self.assertIn("$item.PSIsContainer", sync)
        self.assertNotIn("if (Test-Path -LiteralPath $target)", sync)
        self.assertIn("stale-managed", sync)
        self.assertIn("$fileSyncPairs", sync)
        self.assertIn("$managedFileTargets", sync)
        self.assertIn('Join-Path $srcRoot "skill-domain-mapping.yaml"', sync)
        self.assertIn('$item.LinkType -ne "HardLink"', sync)

        method = (ROOT / "method-router" / "SKILL.md").read_text(encoding="utf-8")
        self.assertNotIn("共 14 个", method)
        self.assertNotIn("ADR（缺失）", method)

    def test_derived_documents_match_the_root_registry(self) -> None:
        self.assertEqual([], load_registry_view().collect_drift(ROOT))

    def test_registry_view_reports_a_missing_final_newline(self) -> None:
        view = load_registry_view()
        sources = [
            config["skills_source"] for config in ROOT_MAPPING_DATA["domains"].values()
        ] + [
            config["routing_source"]
            for config in ROOT_MAPPING_DATA["domains"].values()
            if config["routing_source"].endswith("mapping.yaml")
        ]
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            for relative in sources:
                (root / relative).parent.mkdir(parents=True, exist_ok=True)
                (root / relative).write_text("{}\n", encoding="utf-8")
            (root / view.REGISTRY_NAME).write_text("{}\n", encoding="utf-8")
            self.assertEqual([], view.newline_drift(root, ROOT_MAPPING_DATA))

            for source in (sources[0], sources[-1]):
                (root / source).write_text("{}", encoding="utf-8")
                self.assertEqual(
                    [f"{source} 缺少文件末尾换行"],
                    view.newline_drift(root, ROOT_MAPPING_DATA),
                )
                (root / source).write_text("{}\n", encoding="utf-8")

    def test_registry_view_requires_the_method_block_table(self) -> None:
        view = load_registry_view()
        with self.assertRaisesRegex(ValueError, "缺少「方法论块总览」"):
            view.method_block_count("## 其它\n\n| 块 | 框架 |\n")
        with self.assertRaisesRegex(ValueError, "没有识别到功能块"):
            view.method_block_count("## 方法论块总览\n\n| 块 | 框架 |\n")

    def test_registry_view_reports_stale_readme_regions(self) -> None:
        view = load_registry_view()
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        blocks = view.method_block_count(
            (ROOT / "method-router" / "SKILL.md").read_text(encoding="utf-8")
        )
        self.assertEqual([], view.readme_drift(readme, ROOT_MAPPING_DATA, blocks))

        stale = view.write_region(readme, view.COUNTS_REGION, ["过期内容"])
        self.assertEqual(
            [f"README 生成区 {view.COUNTS_REGION} 与根注册表不一致"],
            view.readme_drift(stale, ROOT_MAPPING_DATA, blocks),
        )
        end_marker = view.END_TEMPLATE.format(name=view.COUNTS_REGION)
        self.assertEqual(
            [f"README 缺少生成区 {view.COUNTS_REGION} 的起止标记"],
            view.readme_drift(
                readme.replace(end_marker, ""), ROOT_MAPPING_DATA, blocks
            ),
        )

    def test_registry_view_rewrite_leaves_a_fresh_readme_unchanged(self) -> None:
        view = load_registry_view()
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        blocks = view.method_block_count(
            (ROOT / "method-router" / "SKILL.md").read_text(encoding="utf-8")
        )
        rewritten = readme
        for name, lines in view.expected_regions(ROOT_MAPPING_DATA, blocks).items():
            rewritten = view.write_region(rewritten, name, lines)
        self.assertEqual(readme, rewritten)

    def test_drawio_counts_track_the_root_registry(self) -> None:
        view = load_registry_view()
        diagram = DIAGRAM_PATH.read_text(encoding="utf-8")
        counts = view.domain_counts(ROOT_MAPPING_DATA)
        self.assertEqual([], view.diagram_drift(diagram, counts))

        total = sum(counts.values())
        stale = diagram.replace(f" · {total} 个具体 Skill", " · 0 个具体 Skill")
        self.assertEqual(
            [
                "drawio 的领域卡片总数与根注册表不一致："
                f"图中 [({len(counts)}, 0)]，注册表 [({len(counts)}, {total})]"
            ],
            view.diagram_drift(stale, counts),
        )

    def test_drawio_check_counts_the_leaf_boxes_in_each_container(self) -> None:
        view = load_registry_view()
        diagram = DIAGRAM_PATH.read_text(encoding="utf-8")
        counts = view.domain_counts(ROOT_MAPPING_DATA)
        key = "meta-skills"
        container = re.search(
            rf'<mxCell id="([^"]+)" value="[^"]*· {key} · (\d+)"', diagram
        )
        identifier, number = container.group(1), int(container.group(2))
        extra_box = (
            f'<mxCell id="probe-leaf" value="probe" vertex="1" parent="{identifier}">'
            '<mxGeometry x="20" y="400" width="320" height="42" as="geometry" /></mxCell>'
        )
        with_extra_box = diagram.replace(
            f'<mxCell id="{identifier}"', extra_box + f'<mxCell id="{identifier}"', 1
        )
        self.assertEqual(
            [
                "drawio 的「领域到 Skill」页里标题计数与叶子方框数不一致："
                f"{key} 标题写 {number} 个、画出 {number + 1} 个方框"
            ],
            view.diagram_drift(with_extra_box, counts),
        )

    def test_drawio_check_rejects_broken_xml_and_conflicting_duplicates(self) -> None:
        view = load_registry_view()
        counts = view.domain_counts(ROOT_MAPPING_DATA)
        with self.assertRaisesRegex(ValueError, "不是合法的 XML"):
            view.diagram_drift("<mxfile><diagram>", counts)

        diagram = DIAGRAM_PATH.read_text(encoding="utf-8")
        key = "meta-skills"
        card = re.search(
            rf'<mxCell id="[^"]+" value="[^"]*&lt;b&gt;{key}&lt;/b&gt;.*?</mxCell>',
            diagram,
        )
        conflicting = card.group(0).replace(
            f"{counts[key]} 个子 Skill", f"{counts[key] + 1} 个子 Skill"
        )
        drift = view.diagram_drift(
            diagram.replace(card.group(0), card.group(0) + conflicting), counts
        )
        self.assertEqual(
            [
                "drawio 里重复出现的领域卡片数字不一致："
                f"{{'{key}': [{counts[key]}, {counts[key] + 1}]}}"
            ],
            [item for item in drift if "重复出现" in item],
        )

    def test_registry_view_counts_failed_and_hung_test_suites(self) -> None:
        view = load_registry_view()
        view.TEST_COMMANDS = (
            (sys.executable, "-c", "import sys; sys.exit(3)"),
            (sys.executable, "-c", "import time; time.sleep(30)"),
            (sys.executable, "-c", "pass"),
        )
        view.TEST_TIMEOUT_SECONDS = 1
        timeouts = []
        outcomes = {
            "import sys; sys.exit(3)": 3,
            "import time; time.sleep(30)": subprocess.TimeoutExpired("sleep", 1),
            "pass": 0,
        }
        with (
            mock.patch.object(
                subprocess, "run", new=fake_test_runner(outcomes, timeouts)
            ),
            contextlib.redirect_stderr(io.StringIO()) as stderr,
        ):
            failed = view.run_test_suites(ROOT)
        self.assertEqual(2, failed)
        self.assertEqual([1, 1, 1], timeouts)
        self.assertEqual(
            [
                "[1/3] 失败：-c import sys; sys.exit(3)",
                "[2/3] 失败：-c import time; time.sleep(30)（超过 1 秒未结束）",
                "[3/3] 通过：-c pass",
            ],
            stderr.getvalue().splitlines(),
        )

    def test_registry_view_names_the_suite_it_cannot_start(self) -> None:
        view = load_registry_view()
        view.TEST_COMMANDS = (("node", "--test", "x.test.mjs"),)
        missing = {"x.test.mjs": FileNotFoundError(2, "找不到文件", "node")}
        with (
            mock.patch.object(subprocess, "run", new=fake_test_runner(missing, [])),
            self.assertRaisesRegex(OSError, "无法启动 --test x.test.mjs"),
        ):
            view.run_test_suites(ROOT)

    def test_layered_registry_expands_each_catalog_relative_to_the_registry(self):
        view = load_registry_view()
        skills = {"zulu": {"aliases": ["索引", "查询"]}, "alpha": {"aliases": ["登记"]}}
        domains = {}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, catalog in (("example", skills), ("empty", {})):
                source = f"{name}/skills.json"
                domains[name] = {"skills_source": source}
                (root / name).mkdir()
                (root / source).write_text(json.dumps(catalog), encoding="utf-8")
            path = root / view.REGISTRY_NAME
            path.write_text(
                json.dumps({"version": "2.0", "domains": domains}), encoding="utf-8"
            )
            registry = view.load_registry(path)
        self.assertEqual(skills, registry["domains"]["example"]["skills"])
        self.assertEqual(
            ["zulu", "alpha"], list(registry["domains"]["example"]["skills"])
        )
        self.assertEqual({"example": 2, "empty": 0}, view.domain_counts(registry))

    def test_layered_registry_rejects_ambiguous_or_unsafe_sources(self):
        view = load_registry_view()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / view.REGISTRY_NAME
            for config in (
                {},
                {"skills": {}},
                {"skills_source": "probe/skills.json", "skills": {}},
                {"skills_source": "../skills.json"},
                {"skills_source": "other/skills.json"},
                {"skills_source": str(path.resolve())},
                {"skills_source": None},
            ):
                with self.subTest(config=config):
                    data = {"version": "2.0", "domains": {"probe": config}}
                    path.write_text(json.dumps(data), encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, "skills_source"):
                        view.load_registry(path)

    def test_registry_rejects_escaping_domains_entries_and_routes(self):
        view = load_registry_view()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / view.REGISTRY_NAME
            for domain, config in (
                ("../other", {"skills": {}}),
                ("probe", {"skills": {}, "entry_path": "other/SKILL.md"}),
                ("probe", {"skills": {}, "routing_source": "probe/../outside.yaml"}),
                ("probe", {"skills": {}, "routing_source": "probe/..\\outside.yaml"}),
            ):
                with self.subTest(domain=domain, config=config):
                    path.write_text(
                        json.dumps({"domains": {domain: config}}), encoding="utf-8"
                    )
                    with self.assertRaisesRegex(ValueError, "无效"):
                        view.load_registry(path)

    def test_registry_rejects_links_outside_the_domain(self):
        view = load_registry_view()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / view.REGISTRY_NAME
            path.write_text(
                '{"domains":{"probe":{"skills_source":"probe/skills.json"}}}',
                encoding="utf-8",
            )
            domain = root / "probe"
            domain.mkdir()
            outside = root / "other.json"
            outside.write_text("{}", encoding="utf-8")
            catalog = domain / "skills.json"
            try:
                catalog.symlink_to(outside)
            except OSError as error:
                self.skipTest(f"无法创建测试用符号链接：{error}")
            with self.assertRaisesRegex(ValueError, "链接路径越界"):
                view.load_registry(path)
            catalog.unlink()
            catalog.write_text('{"leaf":{"aliases":["a"]}}', encoding="utf-8")
            (domain / "leaf").mkdir()
            (domain / "leaf/SKILL.md").symlink_to(outside)
            with self.assertRaisesRegex(ValueError, "链接路径越界"):
                view.load_registry(path)

    def test_layered_registry_reports_missing_and_invalid_catalogs(self):
        view = load_registry_view()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / view.REGISTRY_NAME
            path.write_text(
                '{"domains":{"probe":{"skills_source":"probe/skills.json"}}}',
                encoding="utf-8",
            )
            (root / "probe").mkdir()
            for content in (
                None,
                "{",
                "[]",
                '{"../escape":{"aliases":["a"]}}',
                '{"leaf":{"aliases":"a"}}',
                '{"leaf":{"aliases":[" "]}}',
            ):
                with self.subTest(content=content):
                    if content is not None:
                        (root / "probe/skills.json").write_text(
                            content, encoding="utf-8"
                        )
                    with self.assertRaisesRegex(ValueError, "probe.*skills.json"):
                        view.load_registry(path)

    def test_registry_view_check_fails_closed_on_a_broken_registry(self) -> None:
        view = load_registry_view()
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            path = root / view.REGISTRY_NAME
            copy_repository_inputs(view, root)
            broken = [
                ("{", "无法解析根注册表"),
                ("[]", "根注册表结构不完整：domains 应是非空对象"),
                (
                    '{"domains": {"meta-skills": {}}}',
                    "根注册表结构不完整：领域 meta-skills 缺少 skills 对象",
                ),
            ]
            broken += [
                (
                    json.dumps({"domains": {"meta-skills": {"skills": {}, field: 1}}}),
                    f"根注册表结构不完整：领域 meta-skills 的 {field} 应是字符串",
                )
                for field in view.DOMAIN_TEXT_FIELDS
            ]
            for text, message in broken:
                with self.subTest(message=message):
                    path.write_text(text, encoding="utf-8")
                    with contextlib.redirect_stderr(io.StringIO()) as stderr:
                        exit_code = view.main(["--check", "--root", directory])
                    self.assertEqual(1, exit_code)
                    self.assertIn(f"无法完成校验：{message}", stderr.getvalue())

    def test_registry_view_check_reports_a_missing_registry_field(self) -> None:
        view = load_registry_view()
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            (root / view.REGISTRY_NAME).write_text(
                '{"domains": {"probe": {"skills": {}}}}', encoding="utf-8"
            )
            copy_repository_inputs(view, root)
            (root / view.README_NAME).write_text(
                readme_with_empty_regions(view), encoding="utf-8"
            )
            with contextlib.redirect_stderr(io.StringIO()) as stderr:
                exit_code = view.main(["--check", "--root", directory])
        self.assertEqual(1, exit_code)
        self.assertIn("根注册表的领域条目缺少字段 'entry_path'", stderr.getvalue())

    def test_registry_view_write_fails_closed_without_region_markers(self) -> None:
        view = load_registry_view()
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            shutil.copy2(ROOT / view.REGISTRY_NAME, root / view.REGISTRY_NAME)
            copy_repository_inputs(view, root)
            (root / view.README_NAME).write_text("没有生成区\n", encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()) as stderr:
                exit_code = view.main(["--write", "--root", directory])
        self.assertEqual(1, exit_code)
        self.assertIn("无法写入 README：README 缺少生成区", stderr.getvalue())

    def test_registry_view_write_with_tests_writes_first_then_runs_tests(self) -> None:
        view = load_registry_view()
        view.TEST_COMMANDS = ((sys.executable, "-c", "pass"),)
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            shutil.copy2(ROOT / view.REGISTRY_NAME, root / view.REGISTRY_NAME)
            copy_repository_inputs(view, root)
            (root / view.README_NAME).write_text(
                readme_with_empty_regions(view), encoding="utf-8"
            )
            stdout, stderr = io.StringIO(), io.StringIO()
            with (
                mock.patch.object(
                    subprocess, "run", new=fake_test_runner({"pass": 0}, [])
                ),
                contextlib.redirect_stdout(stdout),
                contextlib.redirect_stderr(stderr),
            ):
                exit_code = view.main(["--write", "--with-tests", "--root", directory])
            readme = (root / view.README_NAME).read_text(encoding="utf-8")
        self.assertEqual(0, exit_code)
        self.assertEqual(
            ["派生物与根注册表一致", "已更新 README 的生成区"],
            stdout.getvalue().splitlines(),
        )
        self.assertEqual(["[1/1] 通过：-c pass"], stderr.getvalue().splitlines())
        blocks = view.method_block_count(
            (ROOT / "method-router" / "SKILL.md").read_text(encoding="utf-8")
        )
        self.assertEqual([], view.readme_drift(readme, ROOT_MAPPING_DATA, blocks))

    def test_registry_view_keeps_captured_output_in_one_encoding(self) -> None:
        view = load_registry_view()
        view.TEST_COMMANDS = ((sys.executable, "-c", "pass"),)
        pinned = "utf-8:backslashreplace"
        for stdout_tty, stderr_tty in (
            (True, True),
            (False, True),
            (True, False),
            (False, False),
        ):
            with self.subTest(stdout_tty=stdout_tty, stderr_tty=stderr_tty):
                seen = []

                def run(command, cwd, check, timeout, env=None):
                    seen.append(env)
                    return subprocess.CompletedProcess(command, 0)

                with (
                    mock.patch.object(subprocess, "run", new=run),
                    mock.patch.object(
                        sys, "stdout", mock.Mock(**{"isatty.return_value": stdout_tty})
                    ),
                    mock.patch.object(
                        sys, "stderr", mock.Mock(**{"isatty.return_value": stderr_tty})
                    ),
                ):
                    view.run_test_suites(ROOT)
                if stdout_tty and stderr_tty:
                    self.assertEqual([None], seen)
                else:
                    self.assertEqual(1, len(seen))
                    self.assertEqual(pinned, seen[0]["PYTHONIOENCODING"])
                    self.assertEqual(
                        {**os.environ, "PYTHONIOENCODING": pinned}, seen[0]
                    )

    def test_registry_view_pins_its_own_captured_output(self) -> None:
        view = load_registry_view()
        for tty in (True, False):
            with self.subTest(tty=tty):
                streams = [mock.Mock(**{"isatty.return_value": tty}) for _ in range(2)]
                with (
                    mock.patch.object(sys, "stdout", streams[0]),
                    mock.patch.object(sys, "stderr", streams[1]),
                ):
                    exit_code = view.main(["--root", str(ROOT)])
                self.assertEqual(0, exit_code)
                for stream in streams:
                    stream.reconfigure.assert_called_once_with(
                        encoding=None if tty else "utf-8", errors="backslashreplace"
                    )

    def test_pre_commit_gate_runs_every_tracked_test_file(self) -> None:
        view = load_registry_view()
        targets = view.tracked_test_targets(ROOT)
        if targets is None:
            self.skipTest("不在 git 检出里或没有 git，列不出受跟踪的测试文件")
        self.assertEqual([], sorted(targets - view.covered_test_targets()))
        self.assertIn(
            "tests", targets - view.covered_test_targets(view.TEST_COMMANDS[1:])
        )
        self.assertEqual(
            {"tests", "a/b.test.mjs"},
            view.covered_test_targets(
                (
                    (sys.executable, "-m", "unittest", "discover", "-s", "tests"),
                    ("node", "--test", "a/b.test.mjs"),
                )
            ),
        )

    def test_pre_commit_gate_guard_recognizes_two_test_namings(self) -> None:
        view = load_registry_view()
        listed = subprocess.CompletedProcess(
            ("git", "ls-files"),
            0,
            stdout=(
                b"tests/test_a.py\0tests/helper.py\0tools/x.test.mjs\0"
                b"foo_test.py\0a.test.js\0"
            ),
        )
        with mock.patch.object(subprocess, "run", return_value=listed):
            self.assertEqual(
                {"tests", "tools/x.test.mjs"}, view.tracked_test_targets(ROOT)
            )
        with mock.patch.object(
            subprocess, "run", side_effect=FileNotFoundError(2, "找不到 git", "git")
        ):
            self.assertIsNone(view.tracked_test_targets(ROOT))

    def test_root_registry_omits_leaf_metadata_owned_by_frontmatter(self) -> None:
        """叶子描述与路径只属于 frontmatter 和命名约定，注册表不重复保存。"""
        for domain, config in ROOT_MAPPING_DATA["domains"].items():
            for leaf, body in (config.get("skills") or {}).items():
                with self.subTest(domain=domain, skill=leaf):
                    self.assertEqual(set(body), {"aliases"})
        self.assertNotIn(
            "skill_name",
            ROOT_MAPPING_DATA["domains"]["method-router"]["skills"]["scqa"],
        )

    def test_root_registry_declares_domain_boundary(self) -> None:
        """每个领域都要有一句职责边界，消解 management 与 method-router 这类相邻域歧义。"""
        for domain, config in ROOT_MAPPING_DATA["domains"].items():
            with self.subTest(domain=domain):
                boundary = config.get("boundary")
                self.assertIsInstance(boundary, str)
                self.assertTrue(boundary.strip())

    def test_creator_scenario_guides_are_reachable_from_the_entry(self) -> None:
        creator = ROOT / "meta-skills" / "skill-creator"
        entry = (creator / "SKILL.md").read_text(encoding="utf-8")
        self.assertRegex(entry, r"(?s)^---\n.+?\n---\n")
        guides = {
            "workflow-template.md": "工程化工作流",
            "evaluation.md": "迭代循环",
            "system-evaluation.md": "体系级任务验收",
            "description-optimization.md": "生成触发",
        }
        links = set(re.findall(r"\]\(references/([^/)]+\.md)\)", entry))
        for name, heading in guides.items():
            with self.subTest(guide=name):
                self.assertIn(name, links)
                body = (creator / "references" / name).read_text(encoding="utf-8")
                self.assertIn(heading, body)
                self.assertNotIn(heading, entry)
        self.assertNotIn(
            "meta-skills/skill-creator", load_registry_view().LEAF_BUDGET_EXEMPT
        )

    def test_registry_and_skill_body_stay_within_context_budget(self) -> None:
        """上下文体积预算防回弹：注册表、领域入口与叶子正文不得超过约定上限。"""
        import importlib.util

        view_path = (
            ROOT / "meta-skills" / "skill-registry" / "scripts" / "registry_view.py"
        )
        spec = importlib.util.spec_from_file_location("registry_view", view_path)
        view = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(view)
        drift = view.budget_drift(ROOT, ROOT_MAPPING_DATA)
        self.assertEqual(drift, [], "超出上下文体积预算：\n" + "\n".join(drift))

    def test_code_review_routes_design_documents_through_design_domain(self) -> None:
        review = (ROOT / "code-review" / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("`design`", review)
        self.assertNotIn("`design-review/SKILL.md`", review)
        self.assertIn("skill-domain-mapping.yaml", review)
        self.assertNotIn("code-review/{subskill-name}/SKILL.md", review)


if __name__ == "__main__":
    unittest.main(verbosity=2)
