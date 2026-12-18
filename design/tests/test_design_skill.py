import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DESIGN_SKILL = ROOT / "design" / "SKILL.md"
AGENTS = ROOT / "AGENTS.md"
UI_UX_SKILL = ROOT / "design" / "ui-ux-pro-max" / "SKILL.md"


def section(text: str, heading: str, next_heading: str) -> str:
    pattern = rf"^{re.escape(heading)}\s*$.*?(?=^{re.escape(next_heading)}\s*$)"
    match = re.search(pattern, text, flags=re.MULTILINE | re.DOTALL)
    if match is None:
        raise AssertionError(f"缺少章节: {heading}")
    return match.group(0)


class DesignSkillContractTest(unittest.TestCase):
    def test_motion_step_order_and_confirmation_boundaries(self):
        skill = ROOT / "design" / "motion-showreel"
        workflow = (skill / "WORKFLOW.md").read_text(encoding="utf-8")
        entry = (skill / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("只完整加载当前步骤", entry)
        self.assertLess(len(workflow.encode()), 6000)
        self.assertIn("第 0 步", workflow)
        links = re.findall(r"\[(\d+) [^\]]+\]\((workflows/[^)]+)\)", workflow)
        self.assertEqual([i for i, _ in links], list("12345678"))
        stages = {}
        for i, filename in links:
            path = skill / filename
            stages[i] = path.read_text(encoding="utf-8")
            self.assertTrue(stages[i].startswith(f"# 第 {i} 步"))
            self.assertNotIn(stages[i], workflow)
        self.assertIn("三项全关", workflow)
        self.assertIn("最早受影响", workflow)
        for file in [skill / "SKILL.md", skill / "WORKFLOW.md", *[skill / f for _, f in links]]:
            for link in re.findall(r"\]\(([^)#]+)", file.read_text(encoding="utf-8")):
                self.assertTrue((file.parent / link).is_file(), f"{file.name} -> {link}")
        for step, rule in {
            "1": "停下来等用户确认，再写 brief",
            "3": "停下来等用户",
            "4": "不执行 `build.sh`",
            "5": "无声",
            "6": "用户确认导出",
            "7": "技术检查",
            "8": "第三方素材",
        }.items():
            self.assertIn(rule, stages[step])

    def test_design_router_has_exact_skill_mappings(self) -> None:
        content = DESIGN_SKILL.read_text(encoding="utf-8")
        expected_routes = (
            "| `ui-ux-pro-max` | UI/UX 知识检索、评审、设计系统建议与实现指导；不直接负责项目文件修改 |",
            "| `frontend-design` | 创建或修改实际前端界面、页面与组件 |",
            "| `hifi-prototype-authoring` | 产出和评审高保真源稿，准备同节点截图、状态和开发交接 |",
            "| `hifi-prototype-implementation` | 依据已确认的原型或设计稿实施，以及对现有界面做逐页独立验收与复审 |",
            "| `drawio-skill` | 流程图、架构图、UML、ER 与 Draw.io 产物 |",
            "| `visualize:visualize` | 对话内交互式可视化、图表、模拟器与解释工具 |",
            "| `motion-showreel` | 用代码制作动效视频、产品片和动态排版，或将 PPT 内容改编为短片，交付 MP4 与源码 |",
            "| `ppt-master` | 可编辑 PPTX、模板、QYF 管理层汇报、原生增强及保留放映效果的视频导出 |",
            "| `presentations:Presentations` / `documents:documents` / `pdf:pdf` | 通用演示文稿、Word 和 PDF 等对应产物 |",
        )
        for route in expected_routes:
            with self.subTest(route=route):
                self.assertIn(route, content)

    def test_design_router_is_thin_and_single_owner(self) -> None:
        content = DESIGN_SKILL.read_text(encoding="utf-8")
        required_contracts = (
            "用户显式指定具体 Skill 时直接服从",
            "每个阶段只选择一个主 Skill",
            "系统或产品问题定义、架构决策与重构方法进入 `method-router`",
            "视觉、交互、图示、动效视频或办公文档产物明确时由 `design` 直接路由",
            "只执行所选主 Skill 的验收合同",
            "不建立第二套生命周期、任务状态或 Git 权限",
        )
        for contract in required_contracts:
            with self.subTest(contract=contract):
                self.assertIn(contract, content)

        forbidden_leaf_details = ("44px", "WCAG", "Tailwind", "Lucide", "CSS token")
        for detail in forbidden_leaf_details:
            with self.subTest(detail=detail):
                self.assertNotIn(detail, content)

    def test_agents_routes_design_domain_only_to_parent(self) -> None:
        content = AGENTS.read_text(encoding="utf-8")
        self.assertIn("skill-domain-mapping.yaml", content)
        self.assertNotIn("## 设计能力", content)
        for leaf in ("ui-ux-pro-max", "frontend-design", "drawio-skill"):
            with self.subTest(leaf=leaf):
                self.assertNotIn(leaf, content)

    def test_ui_ux_leaf_is_guidance_only_and_uses_portable_script_path(self) -> None:
        content = UI_UX_SKILL.read_text(encoding="utf-8")
        frontmatter = content.split("---", 2)[1]
        self.assertNotIn("building", frontmatter)
        self.assertNotIn("fixing interfaces", frontmatter)
        self.assertIn(
            "When the task requires editing UI code, use `frontend-design` as the primary Skill",
            content,
        )
        self.assertNotIn("CLAUDE_PLUGIN_ROOT", content)
        self.assertIn("<ui-ux-pro-max-skill-dir>/scripts/search.py", content)
        self.assertIn(
            "Resolve `<ui-ux-pro-max-skill-dir>` to the absolute directory containing this `SKILL.md`",
            content,
        )
        self.assertNotIn(
            "Then synthesize the design system + detailed searches and implement.",
            content,
        )
        self.assertIn("## Before Delivering Native/Mobile App UI", content)
        self.assertNotIn("`r`n", content)

    def test_agents_preserves_crlf(self) -> None:
        data = AGENTS.read_bytes()
        without_crlf = data.replace(b"\r\n", b"")
        self.assertNotIn(b"\n", without_crlf)

    def test_repository_owned_leaf_skills_are_nested_under_design(self) -> None:
        for name in ("ui-ux-pro-max", "frontend-design", "hifi-prototype-authoring", "hifi-prototype-implementation", "drawio-skill", "motion-showreel", "ppt-master"):
            with self.subTest(name=name):
                self.assertTrue((ROOT / "design" / name / "SKILL.md").is_file())
                self.assertFalse((ROOT / name).exists())


if __name__ == "__main__":
    unittest.main()
