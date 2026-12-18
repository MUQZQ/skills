#!/usr/bin/env python3
"""Repository routing must follow AGENTS -> domain -> concrete Skill."""

import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
AGENTS = ROOT / "AGENTS.md"
DESIGN_SKILL = ROOT / "design" / "SKILL.md"
DESIGN_MAPPING = ROOT / "design" / "references" / "design-mapping.yaml"


class RepositoryDomainRoutingContractTest(unittest.TestCase):
    def test_agents_references_repository_mapping_without_domain_duplication(self) -> None:
        content = AGENTS.read_text(encoding="utf-8")
        self.assertIn("AGENTS.md → 领域模块 → 具体 Skill", content)
        self.assertIn("skill-domain-mapping.yaml", content)
        self.assertNotIn("| 设计与视觉 | `design` |", content)

    def test_design_mapping_is_v1_source_of_truth(self) -> None:
        content = DESIGN_MAPPING.read_text(encoding="utf-8")
        self.assertIn('version: "1.2"', content)
        self.assertIn("domain: design", content)
        self.assertIn("source_of_truth: true", content)
        self.assertIn("registry_source: ../../skill-domain-mapping.yaml", content)
        self.assertIn("resolution: platform_skill_registry", content)
        for route, skill in {
            "ui_ux_guidance": "ui-ux-pro-max",
            "frontend_implementation": "frontend-design",
            "hifi_prototype_authoring": "hifi-prototype-authoring",
            "hifi_prototype_implementation": "hifi-prototype-implementation",
            "diagram": "drawio-skill",
            "interactive_visualization": "visualize:visualize",
            "motion_showreel": "motion-showreel",
            "ppt_master": "ppt-master",
            "presentation": "presentations:Presentations",
            "document": "documents:documents",
            "pdf": "pdf:pdf",
        }.items():
            self.assertIn(f"  {route}:", content)
            block = content.split(f"  {route}:\n", 1)[1].split("\n\n", 1)[0]
            self.assertIn(f"primary_skill: {skill}", block)

    def test_hifi_authoring_and_implementation_are_distinct_routes(self) -> None:
        content = DESIGN_MAPPING.read_text(encoding="utf-8")
        self.assertIn("hifi_prototype_authoring:", content)
        self.assertIn("primary_skill: hifi-prototype-authoring", content)
        self.assertIn("hifi_prototype_implementation:", content)
        self.assertIn("primary_skill: hifi-prototype-implementation", content)
        self.assertIn("keywords: [像素级对齐", content)
        self.assertNotIn("keywords: [高保真,", content)
        self.assertIn("hifi_authoring_and_frontend:", content)
        self.assertIn("交接源稿成为实施基准后转 hifi-prototype-implementation", content)
        self.assertIn("hifi_acceptance_review", content)
        self.assertIn("明确要求生成独立 review 工程时交 independent-tools", content)

    def test_design_router_loads_mapping_before_selecting_leaf(self) -> None:
        content = DESIGN_SKILL.read_text(encoding="utf-8")
        self.assertIn("references/design-mapping.yaml", content)
        self.assertIn("唯一权威路由映射", content)
        self.assertIn("先读取映射，再选择一个主 Skill", content)


if __name__ == "__main__":
    unittest.main(verbosity=2)
