---
template_id: qyf_ppt_html
deck_id: qyf_ppt_html
kind: deck
category: scenario
summary: Full 39-page component library rebuilt from QYF-PPT模板V2.0, with shared SVG deck chrome, source content components, and a native-table exemplar migrated onto it.
keywords: [qyf, enterprise-report, architecture, red-accent, component-library]
primary_color: "#C00000"
canvas_format: ppt169
replication_mode: fidelity
---

# QYF PPT Template V2.0 — Design Specification

## I. Template Overview

This deck template preserves the full 38-page visual component library from `QYF-PPT模板V2.0.pptx` and adds one table-authoring exemplar, but it is no longer a raw flat-slide mirror. Content pages use a shared SVG deck chrome (`qyf-master-bg`, `qyf-master-redbar`, `qyf-master-title`, `qyf-master-logo`) and the original slide content components are migrated onto that shared chrome. This keeps the component density and diagram geometry of the source while giving new content pages a single reusable layout contract.

## II. Color Scheme

| Role | HEX | Usage |
| --- | --- | --- |
| Primary red | `#C00000` | Title anchor, section marks, emphasis bars, ending page |
| Dark text | `#000000` | Main headings and table body |
| Slate text | `#44546A` | Secondary labels and architecture labels |
| Light grey | `#E7E6E6` | Background panels and table fills |
| Mid grey | `#A6A6A6` | Footer, separators, metadata |
| Blue accent | `#5B9BD5` | Architecture layers and process highlights |
| Orange accent | `#ED7D31` | Secondary process nodes |
| Yellow accent | `#FFC000` | KPI highlights and selected nodes |
| Green accent | `#70AD47` | Positive status and capability tags |
| White | `#FFFFFF` | Page background and component surfaces |

## III. Typography

- Display and title stack: `"Microsoft YaHei", "微软雅黑", "Lucida Sans Unicode", Arial, sans-serif`
- Body stack: `"Microsoft YaHei", "微软雅黑", Arial, sans-serif`
- The source deck declares `Lucida Sans Unicode` as theme font and uses `微软雅黑` / `微软雅黑 Light` in slide text.

## IV. Signature Design Elements

- Shared content chrome:
  - `qyf-master-bg`: `qyf_bg.png` at `x=0.07`, `y=0`, `width=1279.87`, `height=720`, softened by `qyf-master-bg-softener` (`#FFFFFF`, `opacity=0.5`) to match the source deck's 50% background-image transparency
  - `qyf-master-redbar`: primary red bar at `x=0.07`, `y=16.53`, `width=8`, `height=37.67`
  - `qyf-master-title`: page title at `x=17.2`, `y=44.7`, `font-size=26.67`, bold, `#C00000`
  - `qyf-master-logo`: lower-right company mark at `x=1140.19`, `y=670.16`, `width=115.68`, `height=31.37`
- Page-level content components are preserved rather than re-abstracted, so tables, diagrams, icon grids, KPI blocks, architecture matrices, and logic diagrams remain visually aligned with the source.
- `028b_content_native_table.svg` is the canonical pure text-grid table exemplar. It includes both a visible SVG fallback and `data-pptx-native="table"` metadata so eligible tables can be exported as real PowerPoint tables when the native-object export path is enabled.
- New content pages should start from this shared chrome first, then place content components below it. Do not copy arbitrary title/header coordinates from source flat slides.
- Content pages keep the shared lower-right company mark.
- Cover and ending pages reuse the original wave background treatment.

## V. Page Roster

| File | Role | Description |
| --- | --- | --- |
| `001_cover.svg` | cover | 正式封面，山脉渐变背景、项目标题、副标题和保密提示。 |
| `002_content_icon_grid.svg` | content | 线性小图标资源页，适合正色图标选择。 |
| `003_content_icon_inverse.svg` | content | 反白图标资源页，适合深色或灰底图标选择。 |
| `004_content_device_icons.svg` | content | 设备与数据连接图标组合，适合系统、数据、组织节点说明。 |
| `005_toc.svg` | toc | 目录页，五段章节入口与简洁编号。 |
| `006_chapter_full.svg` | chapter | 章节过渡页，横向红色标题带和左侧说明。 |
| `007_content_business_architecture.svg` | content | 业务架构泳道图，覆盖角色、场景、流程、能力与服务。 |
| `008_content_technical_architecture.svg` | content | 技术架构分层矩阵，适合总体、运行、开发架构说明。 |
| `009_content_capability_map.svg` | content | 能力地图总览，展示业务、平台与运营能力的映射关系。 |
| `010_content_process_architecture.svg` | content | 流程架构说明，展示输入、策略配置、反馈与服务目录。 |
| `011_content_module_breakdown.svg` | content | 关键模块拆解图，适合模块、接口、数据源和输出关系说明。 |
| `012_content_data_flow.svg` | content | 数据链路设计，展示采集、处理、发布和应用反馈。 |
| `013_content_roadmap.svg` | content | 阶段规划页，结合阶段重点、成果和验收标准。 |
| `014_content_org_collaboration.svg` | content | 组织协同机制页，展示部门边界、流程接口和职责分工。 |
| `015_content_metric_system.svg` | content | 指标体系页，展示效率、体验、质量、成本和负责人维度。 |
| `016_content_solution_highlights.svg` | content | 方案亮点页，适合左右对照和核心结论聚合。 |
| `017_content_landing_path.svg` | content | 落地路径页，卡片式展示基础、方案、协同、推广与运营路径。 |
| `018_content_solution_matrix.svg` | content | 解决方案矩阵，中心方案与外部关键步骤环绕。 |
| `019_content_logic_four_cards.svg` | content | 四卡逻辑图，中心目标与四个策略模块。 |
| `020_content_logic_timeline.svg` | content | 环形流程逻辑图，中心诊断与周边动作节点。 |
| `021_content_logic_ring.svg` | content | 闭环流转逻辑图，适合输入、输出、处理、反馈说明。 |
| `022_content_logic_quadrant.svg` | content | 双视角逻辑图，业务视角与技术视角交叉。 |
| `023_content_logic_grid.svg` | content | 能力闭环逻辑图，中心主题与左右能力标签。 |
| `024_content_factor_diagram.svg` | content | 五个一体化要素图，适合目标、流程、系统、数据、运营一体化说明。 |
| `025_content_capability_matrix.svg` | content | 核心能力矩阵，分阶段展示用户需求、现状、架构选择和场景分析。 |
| `026_content_table_summary.svg` | content | 三列表格摘要，适合投入、收益和综合效益对比。 |
| `027_content_table_matrix.svg` | content | 年度指标对比表，含分类、对象、结论说明。 |
| `028_content_table_data.svg` | content | 数据明细表，适合指标、当前值、目标值、责任人展示。 |
| `028b_content_native_table.svg` | content | 原生表格示例，适合指标明细、项目清单、风险台账和资源矩阵；包含 `data-pptx-native="table"` 元数据。 |
| `029_content_key_conclusion.svg` | content | 关键结论甘特图，展示指标趋势与时间节奏。 |
| `030_content_scenario_cards.svg` | content | 业务场景示意，六个业务场景形成循环流程。 |
| `031_content_plan_cards.svg` | content | 实施计划四阶段卡片，适合需求、设计、建设、上线安排。 |
| `032_content_kpi_stats.svg` | content | 资源配置统计页，大数字指标与配套说明。 |
| `033_content_risk_response.svg` | content | 风险与应对页，左侧风险分布，右侧应对动作。 |
| `034_content_results_showcase.svg` | content | 成果展示页，地图点位与三项成果说明。 |
| `035_content_value_summary.svg` | content | 价值总结页，百分比指标与五类价值维度。 |
| `036_content_next_plan.svg` | content | 后续计划页，多阶段路线图与行动清单。 |
| `037_content_appendix_timeline.svg` | content | 附录说明时间线，展示关键事项、责任人与里程碑。 |
| `038_ending.svg` | ending | 结束页，山脉背景和 THANK YOU 收尾。 |

## VI. Assets

The template bundles the referenced media extracted from the source PPTX. Common recurring assets are renamed semantically where useful: `qyf_bg.png`, `qyf_cover_wave.png`, `qyf_cover_ring.png`, `qyf_cover_tower.png`, `qyf_logo_compact.png`, and `qyf_logo_wide.png`. Slide-specific icons and illustrations keep their imported asset names to preserve exact source geometry.

## VII. Placeholder Overrides

These component-library pages intentionally carry source sample text instead of broad canonical `{{...}}` placeholders. Downstream users select the closest page, edit text in place, and preserve component alignment. For newly generated content pages, the Executor should reproduce the shared content chrome above before adapting any component structure.
