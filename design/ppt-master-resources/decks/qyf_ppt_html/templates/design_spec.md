---
deck_id: qyf_ppt_html
kind: deck
category: scenario
summary: Full 39-page component library rebuilt from QYF-PPT模板V2.0, with shared SVG deck chrome, source content components, and a native-table exemplar migrated onto it.
keywords: [qyf, enterprise-report, architecture, red-accent, component-library]
primary_color: "#C00000"
canvas_format: ppt169
canvas_width: 1280
canvas_height: 720
canvas_viewbox: "0 0 1280 720"
source_canvas_width: 1280
source_canvas_height: 720
source_viewbox: "0 0 1280 720"
replication_mode: fidelity
native_structure_mode: structured
page_count: 39
placeholders:
  cover: []
  toc: []
  chapter: []
  content: []
  ending: []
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

| File | Master | Layout key | PowerPoint picker name | Visual character | Reusable slots |
| --- | --- | --- | --- | --- | --- |
| `001_cover.svg` | QYF 2.0 Brand | cover | Cover | 正式封面，山脉渐变背景、项目标题、副标题和保密提示。 | 标题（`title` 占位槽） |
| `002_content_icon_grid.svg` | QYF 2.0 Content | content | Content | 线性小图标资源页，适合正色图标选择。 | 标题（`title` 占位槽） |
| `003_content_icon_inverse.svg` | QYF 2.0 Content | content | Content | 反白图标资源页，适合深色或灰底图标选择。 | 标题（`title` 占位槽） |
| `004_content_device_icons.svg` | QYF 2.0 Content | content | Content | 设备与数据连接图标组合，适合系统、数据、组织节点说明。 | 标题（`title` 占位槽） |
| `005_toc.svg` | QYF 2.0 Brand | agenda | Agenda | 目录页，五段章节入口与简洁编号。 | 标题（`title` 占位槽） |
| `006_chapter_full.svg` | QYF 2.0 Brand | section | Section Header | 章节过渡页，横向红色标题带和左侧说明。 | 标题（`title` 占位槽） |
| `007_content_business_architecture.svg` | QYF 2.0 Content | content | Content | 业务架构泳道图，覆盖角色、场景、流程、能力与服务。 | 标题（`title` 占位槽） |
| `008_content_technical_architecture.svg` | QYF 2.0 Content | content | Content | 技术架构分层矩阵，适合总体、运行、开发架构说明。 | 标题（`title` 占位槽） |
| `009_content_capability_map.svg` | QYF 2.0 Content | content | Content | 能力地图总览，展示业务、平台与运营能力的映射关系。 | 标题（`title` 占位槽） |
| `010_content_process_architecture.svg` | QYF 2.0 Content | content | Content | 流程架构说明，展示输入、策略配置、反馈与服务目录。 | 标题（`title` 占位槽） |
| `011_content_module_breakdown.svg` | QYF 2.0 Content | content | Content | 关键模块拆解图，适合模块、接口、数据源和输出关系说明。 | 标题（`title` 占位槽） |
| `012_content_data_flow.svg` | QYF 2.0 Content | content | Content | 数据链路设计，展示采集、处理、发布和应用反馈。 | 标题（`title` 占位槽） |
| `013_content_roadmap.svg` | QYF 2.0 Content | content | Content | 阶段规划页，结合阶段重点、成果和验收标准。 | 标题（`title` 占位槽） |
| `014_content_org_collaboration.svg` | QYF 2.0 Content | content | Content | 组织协同机制页，展示部门边界、流程接口和职责分工。 | 标题（`title` 占位槽） |
| `015_content_metric_system.svg` | QYF 2.0 Content | content | Content | 指标体系页，展示效率、体验、质量、成本和负责人维度。 | 标题（`title` 占位槽） |
| `016_content_solution_highlights.svg` | QYF 2.0 Content | content | Content | 方案亮点页，适合左右对照和核心结论聚合。 | 标题（`title` 占位槽） |
| `017_content_landing_path.svg` | QYF 2.0 Content | content | Content | 落地路径页，卡片式展示基础、方案、协同、推广与运营路径。 | 标题（`title` 占位槽） |
| `018_content_solution_matrix.svg` | QYF 2.0 Content | content | Content | 解决方案矩阵，中心方案与外部关键步骤环绕。 | 标题（`title` 占位槽） |
| `019_content_logic_four_cards.svg` | QYF 2.0 Content | content | Content | 四卡逻辑图，中心目标与四个策略模块。 | 标题（`title` 占位槽） |
| `020_content_logic_timeline.svg` | QYF 2.0 Content | content | Content | 环形流程逻辑图，中心诊断与周边动作节点。 | 标题（`title` 占位槽） |
| `021_content_logic_ring.svg` | QYF 2.0 Content | content | Content | 闭环流转逻辑图，适合输入、输出、处理、反馈说明。 | 标题（`title` 占位槽） |
| `022_content_logic_quadrant.svg` | QYF 2.0 Content | content | Content | 双视角逻辑图，业务视角与技术视角交叉。 | 标题（`title` 占位槽） |
| `023_content_logic_grid.svg` | QYF 2.0 Content | content | Content | 能力闭环逻辑图，中心主题与左右能力标签。 | 标题（`title` 占位槽） |
| `024_content_factor_diagram.svg` | QYF 2.0 Content | content | Content | 五个一体化要素图，适合目标、流程、系统、数据、运营一体化说明。 | 标题（`title` 占位槽） |
| `025_content_capability_matrix.svg` | QYF 2.0 Content | content | Content | 核心能力矩阵，分阶段展示用户需求、现状、架构选择和场景分析。 | 标题（`title` 占位槽） |
| `026_content_table_summary.svg` | QYF 2.0 Content | content | Content | 三列表格摘要，适合投入、收益和综合效益对比。 | 标题（`title` 占位槽） |
| `027_content_table_matrix.svg` | QYF 2.0 Content | content | Content | 年度指标对比表，含分类、对象、结论说明。 | 标题（`title` 占位槽） |
| `028_content_table_data.svg` | QYF 2.0 Content | content | Content | 数据明细表，适合指标、当前值、目标值、责任人展示。 | 标题（`title` 占位槽） |
| `028b_content_native_table.svg` | QYF 2.0 Table Content | content_table | Native Table Content | 原生表格示例，适合指标明细、项目清单、风险台账和资源矩阵；包含 `data-pptx-native="table"` 元数据。 | 标题（`title` 占位槽） |
| `029_content_key_conclusion.svg` | QYF 2.0 Content | content | Content | 关键结论甘特图，展示指标趋势与时间节奏。 | 标题（`title` 占位槽） |
| `030_content_scenario_cards.svg` | QYF 2.0 Content | content | Content | 业务场景示意，六个业务场景形成循环流程。 | 标题（`title` 占位槽） |
| `031_content_plan_cards.svg` | QYF 2.0 Content | content | Content | 实施计划四阶段卡片，适合需求、设计、建设、上线安排。 | 标题（`title` 占位槽） |
| `032_content_kpi_stats.svg` | QYF 2.0 Content | content | Content | 资源配置统计页，大数字指标与配套说明。 | 标题（`title` 占位槽） |
| `033_content_risk_response.svg` | QYF 2.0 Content | content | Content | 风险与应对页，左侧风险分布，右侧应对动作。 | 标题（`title` 占位槽） |
| `034_content_results_showcase.svg` | QYF 2.0 Content | content | Content | 成果展示页，地图点位与三项成果说明。 | 标题（`title` 占位槽） |
| `035_content_value_summary.svg` | QYF 2.0 Content | content | Content | 价值总结页，百分比指标与五类价值维度。 | 标题（`title` 占位槽） |
| `036_content_next_plan.svg` | QYF 2.0 Content | content | Content | 后续计划页，多阶段路线图与行动清单。 | 标题（`title` 占位槽） |
| `037_content_appendix_timeline.svg` | QYF 2.0 Content | content | Content | 附录说明时间线，展示关键事项、责任人与里程碑。 | 标题（`title` 占位槽） |
| `038_ending.svg` | QYF 2.0 Brand | closing | Closing | 结束页，山脉背景和 THANK YOU 收尾。 | 标题（`title` 占位槽） |

## VI. Assets

The template bundles the referenced media extracted from the source PPTX. Common recurring assets are renamed semantically where useful: `qyf_bg.png`, `qyf_cover_wave.png`, `qyf_cover_ring.png`, `qyf_cover_tower.png`, `qyf_logo_compact.png`, and `qyf_logo_wide.png`. Slide-specific icons and illustrations keep their imported asset names to preserve exact source geometry.

## VII. Placeholder Overrides

These component-library pages intentionally carry source sample text instead of broad canonical `{{...}}` placeholders. Downstream users select the closest page, edit text in place, and preserve component alignment. For newly generated content pages, the Executor should reproduce the shared content chrome above before adapting any component structure.

## 结构化母版约定（v6.7.3）

本模板工作区遵循 ppt-master v6.7.3 结构化 Deck 合同：每个页面根 `<svg>` 显式声明一个 Master 与一个 Layout，固定层与页面本地内容分开。

| 页面类型 | Master key / name | Layout key / picker name | 固定层 |
| --- | --- | --- | --- |
| 内容页 | `qyf_content_master` / QYF 2.0 Content | `content` / Content | `data-pptx-layer="master"`：画布底色、`qyf-master-bg`（`qyf_bg.png`）、`qyf-master-bg-softener`、`qyf-master-logo`；`data-pptx-layer="layout"`：`qyf-master-redbar` |
| 原生表格页 | `qyf_content_table_master` / QYF 2.0 Table Content | `content_table` / Native Table Content | 同内容页，保留表格页自身的背景浓度 |
| 封面/目录/章节/结束页 | `qyf_brand_master` / QYF 2.0 Brand | `cover` / `agenda` / `section` / `closing` | 画布底色为 Master；品牌画面与页面标题槽为页面本地内容 |

- 每个页面都有一个 `title` 占位槽：内容页为 `qyf-master-title`（承载文字保留 `x="17.2" y="44.7"` 的母版标题位置），品牌页为 `cover-title` / `agenda-title` / `section-title` / `closing-title`，示例文字都可以直接替换。
- 页面本地内容统一放在带 `data-pptx-bounds="0 0 1280 720"` 的根级模块中，保持源页面的绘制顺序与组件几何。
- 背景图与 Logo 通过 `../images/` 引用，图片资产仅移动、不重新编码。
