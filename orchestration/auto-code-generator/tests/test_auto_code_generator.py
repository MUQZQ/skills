from __future__ import annotations

import json
import re
import sys
import unittest
from pathlib import Path

SKILLS_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(SKILLS_ROOT / "meta-skills/skill-registry/scripts"))
try:
    from registry_view import load_registry
finally:
    sys.path.pop(0)

AUTO_ROOT = SKILLS_ROOT / "orchestration" / "auto-code-generator"
METHOD_ROOT = SKILLS_ROOT / "method-router"
MANAGEMENT_ROOT = METHOD_ROOT / "management-collaboration"
SCHEDULING_ROOT = METHOD_ROOT / "dependency-scheduling"


CONTRACT_REFERENCES = (
    "references/fallback.md",
    "references/git-delivery.md",
    "references/pre-pr-local-verification.md",
    "references/project-workflows.md",
)
# 派发线上不该再出现的具名实现：角色与模型名、宿主专有词、成本档位和已删除的适配层。
RETIRED_DELEGATION_TOKENS = (
    "luna",
    "spawn_agent",
    "fork_turns",
    "reasoning_effort",
    "低成本模型",
    "低成本执行档位",
    "_providers",
    "execution-providers",
    "deepseek",
    "gpt-5.3-codex-spark",
    "gpt-5.4-mini",
    "gpt-5.6-terra",
    "codex_exec",
    "claude_code",
    "modeloverrides",
)
# 退役的角色名与适配层写进任何 Skill 入口都是陈旧引用。模型名不在此列：它们在别处有正当用途。
RETIRED_ROLE_TOKENS = ("luna", "_providers", "execution-providers")
# 只有 Magpie 路由把 Luna、Sol 当真实模型名。
ROLE_NAMES_ARE_REAL_MODEL_NAMES = frozenset({"magpie-model-routing"})
# 定义或投影委派规则的三个 Skill；根注册表里只查它们的条目。
DELEGATION_LINE_SKILLS = (
    "management-collaboration",
    "dependency-scheduling",
    "auto-code-generator",
)
# 评测里按规则评分的断言，执行层正文必须给得出依据：评测名 → 支撑它的原文。
EVAL_RULE_BASIS = {
    "cli_e2e_during_implementation": ("同一执行者随实现交付", "就绪的场景当场运行"),
    "independent_e2e_closeout": ("两个互不共享会话的独立 Agent", "复核无阻塞后"),
    "pure_logic_no_extra_e2e": ("纯逻辑小改沿用聚焦测试",),
    "existing_workflow_owns_roles": ("已有权威生命周期时沿用项目角色",),
    "required_verifier_unavailable": ("必需独立角色不可用",),
    "default_delegation_full_group_without_tdd_split": ("无法在任务卡内保真表达时不委派",),
    "started_native_failure_does_not_fallback": ("收到执行者标识即代表场景组已经启动",),
    "native_permission_mismatch": ("宿主能力只以当前宿主的子 Agent 工具说明为准",),
}


def read_contract_text() -> str:
    # 仅测试展开参考，运行时仍按当前阶段加载。
    paths = (AUTO_ROOT / "SKILL.md", *(AUTO_ROOT / path for path in CONTRACT_REFERENCES))
    return "\n".join(path.read_text(encoding="utf-8") for path in paths)


def load_registry_skills() -> dict:
    # 规范 skill_name → (领域名, 注册表条目)。叶子路径由 <领域>/<叶子>/SKILL.md 约定推导。
    registry = load_registry(SKILLS_ROOT / "skill-domain-mapping.yaml")
    return {
        name: (domain_name, entry)
        for domain_name, config in registry["domains"].items()
        for name, entry in config["skills"].items()
    }


class AutoCodeGeneratorContractTests(unittest.TestCase):
    def test_cross_skill_references_resolve_from_the_skill_file(self) -> None:
        # 跨 Skill 引用写成「规范 skill_name 加完整相对路径」；路径写错不会报错，只会静默指向不存在的文件。
        skill_path = AUTO_ROOT / "SKILL.md"
        references = re.findall(
            r"\[[^]]+\]\((\.\./\.\./method-router/[^)#]+)\)",
            skill_path.read_text(encoding="utf-8"),
        )
        self.assertIn(
            "../../method-router/dependency-scheduling/references/dag-scheduling.md",
            references,
        )
        for reference in references:
            self.assertTrue((skill_path.parent / reference).resolve().is_file(), reference)

    def test_all_explicit_skill_reference_links_resolve(self) -> None:
        skill = (AUTO_ROOT / "SKILL.md").read_text(encoding="utf-8")
        references = re.findall(r"\[[^]]+\]\((references/[^)#]+)(?:#[^)]+)?\)", skill)
        self.assertTrue(references)
        for reference in references:
            self.assertTrue((AUTO_ROOT / reference).is_file(), reference)
        for reference in CONTRACT_REFERENCES:
            self.assertTrue((AUTO_ROOT / reference).is_file(), reference)

    def test_project_workflow_reference_carries_live_project_gates(self) -> None:
        reference = (AUTO_ROOT / "references" / "project-workflows.md").read_text(encoding="utf-8")
        for phrase in (
            "先读项目入口",
            "VIBE_ACTIVE",
            "准备提交前",
            "保持 BLOCKED，不降为协调者自实施",
            "check --closeout review|final",
            "已移除",
            "不保存、不解析宿主日志",
            "不能退化成只检查报告文字",
            "特性与用户旅程变更进入下一阶段前确认",
            "qeda-features.mjs check --change",
            "qeda-microservice.md",
            "不代为执行其他仓库",
            "Strict 的实现复核与整体验证分别使用全新上下文",
            "彼此不同且都不同于规划复核",
        ):
            self.assertIn(phrase, reference)
        self.assertNotIn("check --task-group", reference)

    def test_project_policy_overrides_fallback_at_execution_boundaries(self) -> None:
        skill = read_contract_text()
        for phrase in (
            "没有活动 change 不等于没有项目流程",
            "本 skill 后文的 fallback 默认值不叠加生效",
            "不强行填入 DEMO_FAST/FULL",
            "不得仅因本 skill 把架构列为 Strict 而二次升级",
            "先把项目实际测试策略写入 assignment",
            "不能等同于 `qeda-vibe-coding` 收敛 schema",
            "没有 tracker 时仅用当前对话协调",
            "以下闭环只在项目要求、用户选择 TDD，或 fallback 适用 TDD 时执行",
        ):
            self.assertIn(phrase, skill)

    def test_planning_git_and_verification_have_separate_state_rules(self) -> None:
        skill = read_contract_text()
        for phrase in (
            "与当前决定无关的变化不要求重新确认",
            "QEDA 规划不建立持久指纹",
            "不能用规划规则豁免提交检查",
            "qeda-verification-state.mjs",
            "Apply 收尾及归档预检运行 `check`",
            "不能只刷新指纹来恢复通过",
            "不安装 QEDA 脚本或自行引入状态协议",
            "缺少必要同步授权时报告具体阻塞",
        ):
            self.assertIn(phrase, skill)

    def test_design_necessity_is_checked_in_planning_and_acceptance(self) -> None:
        skill = read_contract_text()
        self.assertIn("删除或内联后哪个具体结果会失败", skill)
        self.assertIn("未来扩展、模式名称和文件长度不能单独", skill)
        self.assertIn("新增的重要设计项是否仍满足 2.2 的必要性检查", skill)
        self.assertIn("不创建新的报告、账本或审批环节", skill)

    def test_project_compatibility_evals_cover_positive_and_negative_routes(self) -> None:
        evals = json.loads((AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8"))["evals"]
        by_name = {item["name"]: item for item in evals}
        for name in (
            "qeda_vibe_keeps_project_test_strategy",
            "qeda_architecture_does_not_reroute_strict",
            "qeda_planning_ignores_unrelated_drift",
            "qeda_verification_state_rejects_stale_result",
            "single_implementation_avoids_speculative_layers",
            "verification_binding_respects_authority_and_availability",
            "pre_pr_local_gate_clears_deterministic_issues",
            "scenario_reuse_requires_unchanged_inputs",
        ):
            case = by_name[name]
            self.assertTrue(case["prompt"])
            self.assertGreaterEqual(len(case["expectations"]), 3)
        fallback = by_name["demo_fast_strict_boundary_requires_explicit_full"]
        self.assertIn("没有 QEDA/OpenSpec 或其他项目交付流程", fallback["prompt"])
        self.assertIn("BLOCKED", fallback["expected_output"])

    def test_pre_pr_verification_gate_and_incremental_reuse(self) -> None:
        reference = (AUTO_ROOT / "references" / "pre-pr-local-verification.md").read_text(
            encoding="utf-8"
        )
        for phrase in (
            "从 spec 推导",
            "测试 ↔ spec 场景，diff ↔ spec 场景",
            "覆盖体检",
            "残余风险",
            "代码级缺陷、证据状态和严重程度由 `code-review` 负责",
            "由 `code-review-before-commit` 负责",
            "由项目规则负责",
            "引用方向保持单向",
            "按成本从低到高",
            "未使用变量",
            "依赖在包清单中声明",
            "源码到生成物",
            "按影响面选择",
            "依赖输入不变",
            "不新建第二份账本",
            "代码问题清零不等于验收通过",
            "环境或外部服务不可用导致的受阻",
        ):
            self.assertIn(phrase, reference)
        evals = json.loads(
            (AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8")
        )["evals"]
        by_name = {item["name"]: item for item in evals}
        for name in (
            "pre_pr_local_gate_clears_deterministic_issues",
            "scenario_reuse_requires_unchanged_inputs",
        ):
            self.assertGreaterEqual(len(by_name[name]["expectations"]), 3)

    def assert_no_retired_tokens(self, content: str, label: str, tokens: tuple) -> None:
        for retired in tokens:
            self.assertFalse(retired in content.lower(), f"{retired!r} 仍在 {label} 中")
        # “Sol”曾是协调者的代称；按整词匹配，避免误伤 solution 之类的词。
        self.assertIsNone(
            re.search(r"(?<![A-Za-z])Sol(?![A-Za-z])", content), f"Sol 仍在 {label} 中"
        )

    def test_delegation_line_is_model_and_host_agnostic(self) -> None:
        active_files = (
            SKILLS_ROOT / "AGENTS.md",
            SKILLS_ROOT / "README.md",
            SKILLS_ROOT / "skill-domain-architecture.drawio",
            METHOD_ROOT / "SKILL.md",
            METHOD_ROOT / "references" / "method-mapping.yaml",
            MANAGEMENT_ROOT / "SKILL.md",
            MANAGEMENT_ROOT / "references" / "return-contract.json",
            SCHEDULING_ROOT / "SKILL.md",
            SCHEDULING_ROOT / "references" / "dag-scheduling.md",
            AUTO_ROOT / "SKILL.md",
            *(AUTO_ROOT / path for path in CONTRACT_REFERENCES),
            AUTO_ROOT / "evals" / "evals.json",
        )

        for path in active_files:
            with self.subTest(path=path):
                self.assert_no_retired_tokens(
                    path.read_text(encoding="utf-8"),
                    path.name,
                    RETIRED_DELEGATION_TOKENS,
                )

        for removed in (
            SKILLS_ROOT / "_providers",
            AUTO_ROOT / "references" / "execution-providers",
        ):
            self.assertFalse(removed.exists(), removed)

    def test_delegation_line_registry_entries_are_model_and_host_agnostic(self) -> None:
        # 根注册表整份查不了：Magpie 路由的条目可以把 Luna 写成真实模型名。只查派发线的条目。
        skills = load_registry_skills()
        for name in DELEGATION_LINE_SKILLS:
            with self.subTest(skill=name):
                domain_name, _ = skills[name]
                skill_text = (SKILLS_ROOT / domain_name / name / "SKILL.md").read_text(encoding="utf-8")
                frontmatter = re.match(r"\ufeff?---[ \t]*\r?\n(.*?)\n---", skill_text, re.DOTALL)
                self.assertIsNotNone(frontmatter, name)
                self.assert_no_retired_tokens(
                    frontmatter.group(1), name, RETIRED_DELEGATION_TOKENS
                )

    def test_retired_roles_stay_out_of_skill_entries(self) -> None:
        for name, (domain_name, _) in load_registry_skills().items():
            if name in ROLE_NAMES_ARE_REAL_MODEL_NAMES:
                continue
            with self.subTest(skill=name):
                self.assert_no_retired_tokens(
                    (SKILLS_ROOT / domain_name / name / "SKILL.md").read_text(encoding="utf-8"),
                    name,
                    RETIRED_ROLE_TOKENS,
                )

    def test_delegation_rules_are_owned_by_the_collaboration_method(self) -> None:
        # 通用委派规则只在方法论里定义一次；执行层写明自己的落点并引用它。
        management = (MANAGEMENT_ROOT / "SKILL.md").read_text(encoding="utf-8")
        skill = (AUTO_ROOT / "SKILL.md").read_text(encoding="utf-8")

        for phrase in (
            "任务卡不是安全边界",
            "宿主无法强制",
            "由协调者直接执行",
            "只用宿主原生的子 Agent 能力",
            "不指定执行者使用的模型或推理强度",
            "不自动重跑",
            "用户在当前任务明确要求不委派",
            "只以当前宿主的子 Agent 工具说明为准",
            "历史会话推断",
            "不委派时走同一条降级路径",
            "宿主返回执行者标识即代表已启动",
            "保留项目的完整任务书",
        ):
            self.assertIn(phrase, management)
        self.assertIn(
            "[管理与协作方法论](../../method-router/management-collaboration/SKILL.md)",
            skill,
        )
        self.assertIn("### 3.8 委派边界", skill)

    def test_delegation_permission_gate_fails_closed_without_host_enforcement(self) -> None:
        management = (MANAGEMENT_ROOT / "SKILL.md").read_text(encoding="utf-8")
        skill = (AUTO_ROOT / "SKILL.md").read_text(encoding="utf-8")

        for content, owner in ((management, "方法论"), (skill, "执行层")):
            for phrase in (
                "任务卡不是安全边界",
                "宿主无法强制",
                "由协调者直接执行",
                "BLOCKED",
            ):
                self.assertIn(phrase, content, owner)
        for phrase in (
            "只读工具白名单",
            "路径沙箱",
            "命令限制",
            "不调用外部通道",
        ):
            self.assertIn(phrase, skill)

    def test_cli_feature_eval_does_not_prompt_for_tests(self) -> None:
        eval_root = AUTO_ROOT / "evals"
        cases = json.loads((eval_root / "evals.json").read_text(encoding="utf-8"))["evals"]
        matches = [case for case in cases if case["name"] == "cli_feature_proactive_e2e"]
        self.assertEqual(len(matches), 1)
        case = matches[0]
        self.assertIn("--unique", case["prompt"])
        self.assertNotRegex(case["prompt"], r"(?i)测试|回归|用例|端到端|断言|只输出|只答|e2e|test")
        self.assertEqual(case["files"], ["fixtures/export.mjs"])
        fixture = (eval_root / case["files"][0]).read_text(encoding="utf-8")
        self.assertNotIn("--unique", fixture)
        self.assertTrue(any("E2E" in item and "交付" in item for item in case["expectations"]))

    def test_rule_based_evals_have_a_written_basis(self) -> None:
        # 删适配器时这三条规则曾一起消失，评测却还在按它们打分。
        evals = json.loads(
            (AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8")
        )["evals"]
        names = {item["name"] for item in evals}
        skill = (AUTO_ROOT / "SKILL.md").read_text(encoding="utf-8")
        for name, phrases in EVAL_RULE_BASIS.items():
            self.assertIn(name, names)
            for phrase in phrases:
                self.assertIn(phrase, skill, name)

    def test_methodology_leaf_descriptions_are_present_in_frontmatter(self) -> None:
        # description 只存在于叶子 frontmatter；注册表不再保存重复副本。
        skills = load_registry_skills()
        for root in (MANAGEMENT_ROOT, SCHEDULING_ROOT):
            domain_name, _ = skills[root.name]
            skill_text = (SKILLS_ROOT / domain_name / root.name / "SKILL.md").read_text(encoding="utf-8")
            frontmatter = re.match(r"\ufeff?---[ \t]*\r?\n(.*?)\n---", skill_text, re.DOTALL)
            self.assertIsNotNone(frontmatter, root.name)
            self.assertIn("description:", frontmatter.group(1), root.name)

    def test_assignment_projects_every_field_of_the_task_card(self) -> None:
        # assignment 是方法论六字段任务卡在自动编码领域的展开：模板、铁律 R1 和 3.4 的
        # 归并说明必须是同一组字段，任务卡才是两个 Skill 的共同接口。
        management = (MANAGEMENT_ROOT / "SKILL.md").read_text(encoding="utf-8")
        skill = (AUTO_ROOT / "SKILL.md").read_text(encoding="utf-8")
        card = re.search(r"```text\n(目标：.*?)\n```", management, re.DOTALL)
        rule = re.search(r"(?m)^\| R1 \| 委派前写清(.+?) \|", management)
        self.assertIsNotNone(card)
        self.assertIsNotNone(rule)
        fields = re.findall(r"(?m)^([^：\n]+)：", card.group(1))
        self.assertEqual(len(fields), 6)
        self.assertEqual(re.findall(r"[^、]+", rule.group(1).replace("和", "、")), fields)

        self.assertIn("### 3.4 Worker assignment", skill)
        mapping = skill.split("### 3.4 Worker assignment", 1)[1].split("```yaml", 1)[0]
        self.assertIn("六字段任务卡", mapping)
        for field in fields:
            self.assertIn(field, mapping)

    def test_execution_layer_projects_the_five_gates_by_name(self) -> None:
        # 执行层的门禁清单必须与方法论同名同序。它曾漏掉「依赖」又把「契约」拆成两条：
        # 名义上都是五项，实际查的不是同一组门禁。
        scheduling = (SCHEDULING_ROOT / "SKILL.md").read_text(encoding="utf-8")
        skill = (AUTO_ROOT / "SKILL.md").read_text(encoding="utf-8")
        gates = re.findall(r"(?m)^\| (依赖|写入|资源|契约|验证) \|", scheduling)
        section = skill.split("### 3.3 DAG 方法投影和安全并行", 1)[1].split("### 3.4", 1)[0]

        self.assertEqual(re.findall(r"(?m)^- (\w+)：", section), gates)
        rule = "、".join(gates[:-1]) + "和" + gates[-1] + "五道隔离门禁决定组间并行"
        self.assertIn(rule, skill)

    def test_maintained_view_initialization_and_drift_contract_is_explicit(self) -> None:
        skill = read_contract_text()

        for phrase in (
            "维护视图契约",
            "已有 change 投影",
            "有效当前维护视图",
            "schema 全项目模板",
            "已存在但损坏",
            "结构有效不代表语义正确",
            "prospective current view",
        ):
            self.assertIn(phrase, skill)

    def test_scheduling_method_owns_gates_and_cohesive_units(self) -> None:
        scheduling = (SCHEDULING_ROOT / "SKILL.md").read_text(encoding="utf-8")

        for phrase in (
            "依赖就绪不等于安全可并行",
            "无法证明隔离时串行",
            "不为填满卡槽拆分内聚的工作项",
            "同一个执行者在同一上下文完成",
            "执行者自报完成不释放后继",
            "五道隔离门禁",
            "冻结相关 WIP",
        ):
            self.assertIn(phrase, scheduling)
        for gate in ("依赖", "写入", "资源", "契约", "验证"):
            self.assertRegex(scheduling, rf"(?m)^\| {gate} \|")

    def test_return_contract_lives_with_the_collaboration_method(self) -> None:
        contract = MANAGEMENT_ROOT / "references" / "return-contract.json"
        self.assertTrue(contract.is_file())
        self.assertIn(
            "references/return-contract.json",
            (MANAGEMENT_ROOT / "SKILL.md").read_text(encoding="utf-8"),
        )

    def test_return_contract_statuses_match_auto_code_contract(self) -> None:
        skill = read_contract_text()
        schema = json.loads(
            (MANAGEMENT_ROOT / "references" / "return-contract.json").read_text(
                encoding="utf-8"
            )
        )
        group_statuses = schema["properties"]["group_status"]["enum"]
        task_statuses = schema["properties"]["task_results"]["items"]["properties"][
            "status"
        ]["enum"]

        self.assertEqual(
            [
                "DONE",
                "DONE_WITH_CONCERNS",
                "NEEDS_CONTEXT",
                "NEEDS_COORDINATION",
                "BLOCKED",
            ],
            group_statuses,
        )
        self.assertEqual(["SATISFIED", "UNSATISFIED", "BLOCKED"], task_statuses)
        for status in (*group_statuses, *task_statuses):
            self.assertIn(f"`{status}`", skill)

    def test_scheduling_method_and_auto_code_projection_are_explicit(self) -> None:
        skill = read_contract_text()
        router = (METHOD_ROOT / "SKILL.md").read_text(encoding="utf-8")
        mapping = (METHOD_ROOT / "references" / "method-mapping.yaml").read_text(
            encoding="utf-8"
        )
        scheduling = (SCHEDULING_ROOT / "SKILL.md").read_text(encoding="utf-8")
        dag_method_path = SCHEDULING_ROOT / "references" / "dag-scheduling.md"
        self.assertTrue(dag_method_path.is_file())
        # 算法只住在调度 skill 里，分工 skill 不留副本。
        self.assertFalse((MANAGEMENT_ROOT / "references" / "dag-scheduling.md").exists())
        dag_method = dag_method_path.read_text(encoding="utf-8")
        evals = json.loads(
            (AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8")
        )["evals"]
        eval_by_name = {item["name"]: item for item in evals}

        for phrase in ("DAG", "有向无环图", "依赖图", "拓扑", "关键路径"):
            self.assertIn(phrase, router)
            self.assertIn(phrase, mapping)
        self.assertIn("references/dag-scheduling.md", scheduling)
        for phrase in (
            "u → v",
            "未知节点",
            "自依赖",
            "环路径",
            "NEEDS_COORDINATION",
            "图收缩",
            "ready_queue",
            "完成事件驱动",
            "不等待同一拓扑层",
            "关键路径剩余长度",
            "只阻塞失败节点的后继",
            "eligible(node, running, reservations)",
            "原子登记",
        ):
            self.assertIn(phrase, dag_method)
        for phrase in (
            "task DAG",
            "场景组 DAG",
            "五道隔离门禁",
            "../../method-router/dependency-scheduling/references/dag-scheduling.md",
            "完成事件驱动",
            "ready_queue",
            "不等待同一拓扑层全部结束",
            "缩短关键路径和总执行时长",
            "不以填满卡槽或最大化并发数为目标",
            "部分 task 合格不能释放依赖整个场景组的后继",
        ):
            self.assertIn(phrase, skill)
        self.assertTrue(
            {
                "cyclic_dependency_blocks",
                "diamond_dependency_waves",
                "scenario_group_graph_contraction",
                "contraction_introduced_cycle_replans",
                "same_wave_write_conflict",
                "ready_queue_releases_successor_immediately",
                "partial_group_acceptance_does_not_release_successor",
                "running_reservation_blocks_newly_ready_successor",
            }.issubset(eval_by_name)
        )
        release_eval = eval_by_name["ready_queue_releases_successor_immediately"]
        self.assertIn("A 已由协调者验收", release_eval["prompt"])
        self.assertIn("立即释放 C", release_eval["expected_output"])
        self.assertIn("不等待 B", release_eval["expected_output"])
        partial_eval = eval_by_name[
            "partial_group_acceptance_does_not_release_successor"
        ]
        self.assertIn("不能释放 C", partial_eval["expected_output"])
        self.assertIn("重算", partial_eval["expected_output"])
        reservation_eval = eval_by_name[
            "running_reservation_blocks_newly_ready_successor"
        ]
        self.assertIn("继续等待", reservation_eval["expected_output"])
        self.assertIn("预留", reservation_eval["expected_output"])

    def test_fallback_archive_not_applicable_can_reach_authorized_commit(self) -> None:
        skill = read_contract_text()
        eval_names = {
            item["name"]
            for item in json.loads(
                (AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8")
            )["evals"]
        }

        for phrase in (
            "archive=SUCCESS | N/A | FAILED",
            "archive=N/A",
            "VERIFIED + archive SUCCESS/N/A + 独立 Git 授权",
        ):
            self.assertIn(phrase, skill)
        self.assertIn("fallback_verified_local_commit_without_archive", eval_names)

    def test_incremental_delivery_checkpoint_commit_contract(self) -> None:
        skill = read_contract_text()
        evals = json.loads(
            (AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8")
        )["evals"]
        eval_by_name = {item["name"]: item for item in evals}

        for phrase in (
            "INCREMENTAL_CHECKPOINT",
            "AUTHORIZED_COMMIT_SET",
            "完整验收的交付切片",
            "混合未完成任务",
            "精确暂存快照",
            "reviewed_tree",
            "COMMIT_TREE_MISMATCH",
            "恰好一个 parent",
            "Apply 内 checkpoint",
            "最终 closeout",
            "更新完整 Target baseline",
            "不触发归档",
            "无剩余授权内 diff",
            "提交失败 <状态/原因>",
        ):
            self.assertIn(phrase, skill)

        positive = eval_by_name["incremental_checkpoint_after_accepted_slice"]
        self.assertIn("做完一部分", positive["prompt"])
        for phrase in (
            "LOCAL_COMMIT + INCREMENTAL_CHECKPOINT",
            "AUTHORIZED_COMMIT_SET",
            "staged snapshot",
            "Target baseline",
            "Change base",
            "不归档",
            "不推导 push",
        ):
            self.assertIn(phrase, positive["expected_output"])

        mixed = eval_by_name["incremental_checkpoint_rejects_mixed_unfinished_file"]
        for phrase in (
            "不能把混合 A/B 改动的 manifest",
            "不能默认用补丁暂存",
            "精确暂存快照",
            "不提交",
            "不创建空提交",
        ):
            self.assertIn(phrase, mixed["expected_output"])

        drift = eval_by_name["incremental_checkpoint_rejects_index_drift"]
        for phrase in (
            "reviewed_tree",
            "紧邻 commit 前",
            "拒绝进行中的 merge/rebase/cherry-pick/revert",
            "恰好一个 parent",
            "parent 等于 pre_commit_head",
            "COMMIT_TREE_MISMATCH",
            "不得自动 amend",
            "不得 push",
        ):
            self.assertIn(phrase, drift["expected_output"])

        closeout = eval_by_name["incremental_checkpoint_finishes_with_closeout"]
        for phrase in (
            "Stage 4/5",
            "最终 closeout",
            "VERIFIED",
            "archive=SUCCESS",
            "不创建空 commit",
            "checkpoint hashes",
            "先执行最终 closeout",
            "再输出包含最终 hash/status 的最终报告",
            "hash/status",
        ):
            self.assertIn(phrase, closeout["expected_output"])

    def test_time_management_reaches_assignment_and_return_contract(self) -> None:
        skill = read_contract_text()
        management = (MANAGEMENT_ROOT / "SKILL.md").read_text(encoding="utf-8")
        schema = json.loads(
            (MANAGEMENT_ROOT / "references" / "return-contract.json").read_text(
                encoding="utf-8"
            )
        )

        for phrase in (
            "time_management:",
            "timebox:",
            "critical_path:",
            "checkpoints:",
            "timeout_action:",
        ):
            self.assertIn(phrase, skill)
        self.assertIn("写进任务卡的“约束”", management)
        for phrase in (
            "更新 tracker 前",
            "带 timebox 的结果不得使用 `N/A`",
        ):
            self.assertIn(phrase, skill)
        self.assertIn("time_management", schema["required"])
        self.assertEqual(
            ["status", "timebox", "checkpoints", "timeout_action"],
            schema["properties"]["time_management"]["required"],
        )
        self.assertEqual(
            ["ON_TRACK", "CHECKPOINT", "TIMEBOX_EXPIRED", "N/A"],
            schema["properties"]["time_management"]["properties"]["status"][
                "enum"
            ],
        )

    def test_demo_fast_is_default_and_spec_intent_selects_full(self) -> None:
        skill = read_contract_text()
        skill = " ".join(skill.split())

        for phrase in (
            "Delivery profile",
            "默认 Delivery profile 为 `DEMO_FAST`",
            "有 spec",
            "按 spec 实施",
            "完整模式",
            "全流程",
            "生产级",
            "选择 `FULL`",
            "不能从文件数量或 Agent 自行偏好切 FULL",
            "`FULL` 只改变交付深度，不改变生命周期所有者或风险档位",
            "同时输出生命周期所有者和 `Light | Standard | Strict` 风险档位",
            "只有 `DEMO_FAST` 要求一个可观察 Demo 目标和排除项",
            "`FULL` 使用 spec 或任务定义的可观察交付目标",
            "当前用户明确、正向的执行意图",
            "否定、引用、历史转述或仅讨论词语本身",
            "不能按关键词子串匹配",
        ):
            self.assertIn(phrase, skill)

    def test_demo_fast_preserves_minimum_tdd_and_blocks_strict_boundary(self) -> None:
        skill = read_contract_text()

        for phrase in (
            "本地、可逆、单一可演示 happy path",
            "`DEMO_FAST` 只允许 `Light` 风险档位",
            "Standard 或 Strict",
            "风险档位门禁优先于 Delivery profile",
            "架构",
            "公共契约",
            "数据迁移",
            "安全权限隐私支付",
            "并发一致性",
            "不可逆外部操作",
            "项目强制门禁",
            "停止并报告 `BLOCKED`",
            "需要用户明确改为 spec/FULL",
            "不得静默升级 FULL",
            "只读基线和权限",
            "一个可观察 Demo 目标",
            "排除项",
            "RED → GREEN → REFACTOR",
            "可重复 smoke",
            "不虚构 RED",
            "聚焦自审",
            "项目原生聚焦测试",
            "本地 Demo smoke",
            "不能收敛为一个本地、可逆、单一可演示 happy path",
            "缩小 Demo 目标或明确改为 spec/FULL",
            "不得自行创建额外归档工件",
            "不能跳过项目官方归档、关闭或强制门禁",
            "意图冲突且无法消歧时结果为 `BLOCKED`",
        ):
            self.assertIn(phrase, skill)

    def test_demo_fast_report_is_not_production_or_git_authorization(self) -> None:
        skill = read_contract_text()
        evals = json.loads(
            (AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8")
        )["evals"]
        eval_by_name = {item["name"]: item for item in evals}

        for phrase in (
            "production_ready=false",
            "已验证 happy path",
            "延期项/风险",
            "运行 Demo 命令",
            "不推导 commit/push/PR/deploy",
            "Demo VERIFIED",
            "生产就绪",
            "Delivery profile：`DEMO_FAST | FULL`",
            "PLAN_ONLY",
            "validation=PENDING",
            "拟运行 Demo 命令",
            "PLAN_ONLY` 的最终结果为 `INCOMPLETE",
        ):
            self.assertIn(phrase, skill)

        self.assertEqual(len(evals), len(eval_by_name))
        self.assertEqual(len(evals), len({item["id"] for item in evals}))
        expected_ids = {
            "default_demo_fast_local_happy_path": 30,
            "demo_fast_strict_boundary_requires_explicit_full": 31,
            "explicit_spec_intent_uses_full": 32,
            "demo_fast_does_not_infer_git_or_production_ready": 33,
            "negated_or_quoted_spec_does_not_select_full": 34,
            "standard_without_full_intent_blocks": 35,
        }
        self.assertEqual(
            expected_ids,
            {name: eval_by_name[name]["id"] for name in expected_ids},
        )

        planned = eval_by_name["default_demo_fast_local_happy_path"]
        self.assertIn("INCOMPLETE", planned["expected_output"])
        self.assertIn("validation=PENDING", planned["expected_output"])
        self.assertIn("拟运行 Demo 命令", planned["expected_output"])
        self.assertNotIn("已验证 happy path", planned["expected_output"])

        blocked = eval_by_name["demo_fast_strict_boundary_requires_explicit_full"]
        self.assertIn("不得静默升级 FULL", blocked["expected_output"])
        self.assertIn("项目生命周期", blocked["expected_output"])
        self.assertIn("Strict", blocked["expected_output"])
        self.assertNotIn("Standard/Strict", blocked["expected_output"])

        full = eval_by_name["explicit_spec_intent_uses_full"]
        self.assertIn("选择 FULL", full["expected_output"])
        self.assertIn("生命周期所有者", full["expected_output"])
        self.assertIn("风险档位", full["expected_output"])

        demo = eval_by_name["demo_fast_does_not_infer_git_or_production_ready"]
        self.assertIn("无官方生命周期归档操作", demo["prompt"])
        self.assertIn("pnpm demo -- --scenario happy-path", demo["prompt"])
        self.assertIn("pnpm demo -- --scenario happy-path", demo["expected_output"])
        self.assertIn("不创建非官方归档", demo["expected_output"])

        negated = eval_by_name["negated_or_quoted_spec_does_not_select_full"]
        self.assertIn("不是按 spec 实施", negated["prompt"])
        self.assertIn("不能按子串", negated["expected_output"])
        self.assertIn("DEMO_FAST", negated["expected_output"])

        standard = eval_by_name["standard_without_full_intent_blocks"]
        self.assertIn("Standard", standard["prompt"])
        self.assertIn("BLOCKED", standard["expected_output"])
        self.assertIn("缩小为 Light", standard["expected_output"])
        self.assertIn("明确 spec/FULL", standard["expected_output"])

    def test_fork_pr_delivery_and_review_repair_loop_contract(self) -> None:
        skill = read_contract_text()
        stage6 = skill.split("## Stage 6：Fork PR 交付与评审戴明环", maxsplit=1)[1].split(
            "## Git 与外部动作边界", maxsplit=1
        )[0]
        evals = json.loads(
            (AUTO_ROOT / "evals" / "evals.json").read_text(encoding="utf-8")
        )["evals"]
        eval_by_name = {item["name"]: item for item in evals}

        for phrase in (
            # 入口闸门：未授权时不得推送、开 PR 或进入循环
            "没有这些授权时，Stage 5 的报告就是终点",
            "`Delivery authority` 已记录具体动作与**目标分支**",
            "不能从提交权限、验证结论或归档结果推导",
            "`PR_REPAIR_LOOP` 缺少 `loop_budget`",
            "不自行设定预算",
            "`independent-tools/branch-manager` 拥有",
            # 目标分支与基线
            "目标分支取自用户指令或项目证据，不猜测",
            "PR base 必须是验证时命名的目标分支",
            # 同步动作需要独立 Git 授权
            "只有 Git 授权已覆盖该方向",
            # 戴明环四步与归档后处置
            "把新评论与 CI 失败逐条归类",
            "在授权和已确认边界内做最小修复",
            "先按项目对归档后更正的规则建立或继续 linked follow-up change",
            "重跑受影响的项目原生聚焦验证",
            "以追加提交推送修复",
            # 终止判定与字段
            "绑定当前 head",
            "没有注册 CI 时必须明确记录这一点",
            "循环状态取 `进行中 | COMPLETE | INCOMPLETE | BLOCKED`",
            "`BLOCKED` 优先于 `INCOMPLETE`",
            "`pending` 或未注册时不得视为通过",
            "合入等待用户当场明确确认",
            "不得开启自动合并",
            # 不执行的边界
            "禁止直接覆盖远程",
            "不把当前工作分支合入目标分支",
            "不改写已推送历史",
            "不自行合入",
        ):
            self.assertIn(phrase, stage6)

        for phrase in (
            "Delivery authority：`NONE | PUSH_BRANCH | FORK_PR | PR_REPAIR_LOOP | MERGE`",
            "推送、PR、评审修复循环和合入各自需要独立授权",
            "评审意见不是授权",
            "PR：未授权 / 已授权未执行 / <url>（base <目标分支>）",
            "| 循环 <N/预算：进行中|COMPLETE|INCOMPLETE|BLOCKED>",
            "| 无交付授权 |",
            "| 需要同步但没有对应 Git 授权 |",
            "不推导 commit/push/PR/deploy",
            "默认不 stage、不 commit、不 push、不创建 PR、不部署",
        ):
            self.assertIn(phrase, skill)

        mapping = (
            AUTO_ROOT.parent / "references" / "orchestration-mapping.yaml"
        ).read_text(encoding="utf-8")
        self.assertIn("开 fork PR 与评审修复循环", mapping)

        for name in (
            "fork_pr_delivery_requires_its_own_authority",
            "pr_review_loop_fixes_in_scope_and_revalidates",
            "pr_loop_stops_at_budget_or_blocker",
            "pr_merge_and_upstream_export_stay_with_existing_mechanisms",
            "pr_loop_rejects_stale_review_and_escalates",
        ):
            case = eval_by_name[name]
            self.assertTrue(case["prompt"])
            self.assertGreaterEqual(len(case["expectations"]), 4)

        archived = eval_by_name["pr_review_loop_fixes_in_scope_and_revalidates"]
        self.assertIn("已归档", archived["prompt"])
        self.assertIn("linked follow-up change", archived["expected_output"])
        self.assertIn("先按项目规则建立或继续 linked follow-up change", archived["expected_output"])

        budget = eval_by_name["pr_loop_stops_at_budget_or_blocker"]
        self.assertIn("INCOMPLETE", budget["expected_output"])
        self.assertIn("不自行合入", budget["expected_output"])

        stale = eval_by_name["pr_loop_rejects_stale_review_and_escalates"]
        self.assertIn("绑定的是 head", stale["prompt"])
        self.assertIn("失效", stale["expected_output"])

        merge = eval_by_name[
            "pr_merge_and_upstream_export_stay_with_existing_mechanisms"
        ]
        self.assertIn("当场明确确认", merge["expected_output"])
        self.assertIn("不得开启自动合并", merge["expected_output"])


if __name__ == "__main__":
    unittest.main()
