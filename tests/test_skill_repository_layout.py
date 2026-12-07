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

ROOT_MAPPING_DATA = json.loads(
    (ROOT / "skill-domain-mapping.yaml").read_text(encoding="utf-8")
)
DOMAIN_CHILDREN = {
    domain: set(config["skills"])
    for domain, config in ROOT_MAPPING_DATA["domains"].items()
}
ROOT_SKILLS = set(DOMAIN_CHILDREN)
MOVED_CHILDREN = {
    child: domain for domain, children in DOMAIN_CHILDREN.items() for child in children
}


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


class SkillRepositoryLayoutContractTest(unittest.TestCase):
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
        for domain, children in DOMAIN_CHILDREN.items():
            for child in children:
                with self.subTest(domain=domain, child=child):
                    self.assertEqual(
                        f"{domain}/{child}/SKILL.md",
                        registry["domains"][domain]["skills"][child]["path"],
                    )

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
        mapping = json.loads(
            (ROOT / "skill-domain-mapping.yaml").read_text(encoding="utf-8")
        )
        self.assertTrue(mapping["source_of_truth"])
        self.assertEqual(set(DOMAIN_CHILDREN), set(mapping["domains"]))
        for domain, children in DOMAIN_CHILDREN.items():
            self.assertEqual(children, set(mapping["domains"][domain]["skills"]))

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
        self.assertTrue(all("_providers" not in str(path) for path in paths))

    def test_published_trees_contain_only_registered_skill_entries(self) -> None:
        expected = {ROOT / domain / "SKILL.md" for domain in ROOT_SKILLS}
        expected.update(
            ROOT / entry["path"]
            for domain in ROOT_MAPPING_DATA["domains"].values()
            for entry in domain["skills"].values()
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
        mapping = json.loads(
            (ROOT / "skill-domain-mapping.yaml").read_text(encoding="utf-8")
        )
        registered_names = []
        for domain, children in DOMAIN_CHILDREN.items():
            for directory_name in children:
                with self.subTest(domain=domain, skill=directory_name):
                    skill = mapping["domains"][domain]["skills"][directory_name]
                    skill_path = ROOT / skill["path"]
                    self.assertTrue(skill_path.read_bytes().startswith(b"---"))
                    frontmatter_name = re.search(
                        r"(?m)^name:\s*([^\r\n]+)",
                        skill_path.read_text(encoding="utf-8"),
                    )
                    self.assertIsNotNone(frontmatter_name)
                    self.assertEqual(
                        skill["skill_name"], frontmatter_name.group(1).strip()
                    )
                    self.assertTrue(skill["skill_name"].strip())
                    self.assertTrue(skill["description"].strip())
                    self.assertNotIn(skill["description"].strip(), {">", "|"})
                    self.assertEqual(
                        f"{domain}/{directory_name}/SKILL.md",
                        skill["path"],
                    )
                    registered_names.append(skill["skill_name"])
        self.assertEqual(len(registered_names), len(set(registered_names)))

    def test_method_router_supports_blank_slate_discovery(self) -> None:
        method_skills = ROOT_MAPPING_DATA["domains"]["method-router"]["skills"]
        self.assertIn("discovery-sprint", method_skills)

        skill_path = ROOT / method_skills["discovery-sprint"]["path"]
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

        skill_path = ROOT / literary_skills["novel-topic-discovery"]["path"]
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

        provider = (
            ROOT
            / "orchestration"
            / "auto-code-generator"
            / "references"
            / "execution-providers"
            / "sol-luna.md"
        ).read_text(encoding="utf-8")
        self.assertIn("按 `../..`（向上两级）", provider)
        self.assertNotIn("向上三级", provider)

    def test_derived_documents_match_the_root_registry(self) -> None:
        self.assertEqual([], load_registry_view().collect_drift(ROOT))

    def test_registry_view_reports_a_missing_final_newline(self) -> None:
        view = load_registry_view()
        sources = [
            config["routing_source"]
            for config in ROOT_MAPPING_DATA["domains"].values()
            if config["routing_source"].endswith("mapping.yaml")
        ]
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            for relative in sources:
                (root / relative).parent.mkdir(parents=True)
                (root / relative).write_text("{}\n", encoding="utf-8")
            (root / view.REGISTRY_NAME).write_text("{}\n", encoding="utf-8")
            self.assertEqual([], view.newline_drift(root, ROOT_MAPPING_DATA))

            (root / sources[0]).write_text("{}", encoding="utf-8")
            self.assertEqual(
                [f"{sources[0]} 缺少文件末尾换行"],
                view.newline_drift(root, ROOT_MAPPING_DATA),
            )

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

    def test_registry_view_counts_failed_and_hung_test_suites(self) -> None:
        view = load_registry_view()
        view.TEST_COMMANDS = (
            (sys.executable, "-c", "import sys; sys.exit(3)"),
            (sys.executable, "-c", "import time; time.sleep(30)"),
            (sys.executable, "-c", "pass"),
        )
        view.TEST_TIMEOUT_SECONDS = 1
        with contextlib.redirect_stderr(io.StringIO()) as stderr:
            failed = view.run_test_suites(ROOT)
        self.assertEqual(2, failed)
        self.assertEqual(
            [
                "[1/3] 失败：-c import sys; sys.exit(3)",
                "[2/3] 失败：-c import time; time.sleep(30)（超过 1 秒未结束）",
                "[3/3] 通过：-c pass",
            ],
            stderr.getvalue().splitlines(),
        )

    def test_registry_view_check_fails_closed_on_a_broken_registry(self) -> None:
        view = load_registry_view()
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            (root / view.REGISTRY_NAME).write_text("{", encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()) as stderr:
                exit_code = view.main(["--check", "--root", str(root)])
        self.assertEqual(1, exit_code)
        self.assertIn("无法完成校验", stderr.getvalue())

    def test_registry_view_write_fails_closed_without_region_markers(self) -> None:
        view = load_registry_view()
        with tempfile.TemporaryDirectory(prefix="ccs-registry-test-") as directory:
            root = Path(directory)
            (root / view.REGISTRY_NAME).write_text(
                json.dumps(ROOT_MAPPING_DATA, ensure_ascii=False), encoding="utf-8"
            )
            (root / view.METHOD_SKILL).parent.mkdir(parents=True)
            (root / view.METHOD_SKILL).write_text(
                (ROOT / view.METHOD_SKILL).read_text(encoding="utf-8"), encoding="utf-8"
            )
            (root / view.README_NAME).write_text("没有生成区\n", encoding="utf-8")
            with contextlib.redirect_stderr(io.StringIO()) as stderr:
                exit_code = view.main(["--write", "--root", str(root)])
        self.assertEqual(1, exit_code)
        self.assertIn("无法写入 README：README 缺少生成区", stderr.getvalue())

    def test_code_review_routes_design_documents_through_design_domain(self) -> None:
        review = (ROOT / "code-review" / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("`design`", review)
        self.assertNotIn("`design-review/SKILL.md`", review)
        self.assertIn("skill-domain-mapping.yaml", review)
        self.assertNotIn("code-review/{subskill-name}/SKILL.md", review)


if __name__ == "__main__":
    unittest.main(verbosity=2)
