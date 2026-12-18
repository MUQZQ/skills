---
deck_id: rd-technical-blueprint
kind: deck
category: scenario
summary: QYF 2.0 derived technical blueprint template for architecture reviews, module breakdowns, data flows, roadmaps, and native interface tables.
keywords: [qyf, qyf-2.0, enterprise-report, deck-template]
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
page_count: 10
placeholders:
  cover: []
  toc: []
  chapter: []
  content: []
  ending: []
---

# 研发中心技术架构蓝图模板

## I. Template Overview

- 基准母版：QYF 2.0 官方模板。本 Deck 派生自 QYF 2.0，保留其母版视觉系统和组件几何，只按场景调整内容选题。
- 工作区契约：ppt-master v6.7.3 结构化 Deck 模板；页面 SVG 与 `design_spec.md` 位于 `templates/`，图片资产位于 `images/`。

| Application context | Definition |
| --- | --- |
| Recurring presentation family | 研发中心技术架构蓝图模板 |
| Intended audiences and outcomes | 面向企业内部汇报、评审或客户沟通场景，帮助受众快速理解结论、证据与下一步动作 |
| Delivery and reading assumptions | 以会议讲解为主，兼顾会后流转与复核；页面保留关键结论与必要证据 |
| Representative narrative/page roles | 沿用 QYF 页面语法：封面、目录、章节、内容组件页与结束页；具体选页、重复与顺序由当前项目 Strategist 决定 |

## II. Color Scheme

| Role | Color | Application |
| --- | --- | --- |
| Primary red | `#C00000` | 标题锚点、章节标记、强调条与结束页 |
| Dark text | #000000 | 主标题与表格正文 |
| Slate text | #44546A | 次级标签与架构说明 |
| Light grey | #E7E6E6 | 背景面板与表格填充 |
| Mid grey | #A6A6A6 | 页脚、分隔线与元信息 |
| White | #FFFFFF | 页面背景与组件承载面 |

## III. Typography

| Role | Font stack | Application |
| --- | --- | --- |
| Chinese title and body | `"Microsoft YaHei", "微软雅黑", Arial, sans-serif` | 标题、正文、目录项与中文品牌说明 |
| Latin label and folio | `Arial, "Microsoft YaHei", sans-serif` | 英文标识、日期与页码 |

字体栈只使用常见系统字体；Windows 优先微软雅黑，macOS 可回退苹方，不依赖额外字体安装。

## IV. Signature Design Elements

- 共享内容页页眉：`qyf-master-bg`（`qyf_bg.png`）、`qyf-master-bg-softener`、`qyf-master-redbar`、`qyf-master-title`、`qyf-master-logo`。
- 封面/章节/结束页沿用 QYF 封面处理：`qyf_bg.png`，并按页面保留山脉波浪、圆环、塔形线稿与底部保密提示。
- 内容组件保留源模板的业务架构、技术架构、流程、路线图、表格、KPI、风险与总结几何，不重新发明图表语言。
- 内容页标题由 `title` 占位槽承载，承载文字保留 `x="17.2" y="44.7"`、`font-size="26.67"`、`#C00000` 粗体的母版标题位置，示例文字可直接替换。
- 原生表格示例页（见 Page Roster 中标注 `table` 的页面）包含 `data-pptx-native="table"` 元数据与 `ppt-master.semantic-table.v2` JSON，可在原生对象导出路径中转换为真实 PowerPoint 表格。

## V. Page Roster

| File | Master | Layout key | PowerPoint picker name | Visual character | Reusable slots |
| --- | --- | --- | --- | --- | --- |
| `001_cover.svg` | QYF 2.0 Brand | cover | Cover | 正式封面，山脉渐变背景、项目标题、副标题和保密提示。 | 标题（`title` 占位槽） |
| `002_toc.svg` | QYF 2.0 Brand | agenda | Agenda | 目录页，五段章节入口与简洁编号。 | 标题（`title` 占位槽） |
| `003_chapter_architecture.svg` | QYF 2.0 Brand | section | Section Header | 章节过渡页，横向红色标题带和左侧说明。 | 标题（`title` 占位槽） |
| `004_technical_architecture.svg` | QYF 2.0 Content | content | Content | 技术架构分层矩阵，适合总体、运行、开发架构说明。 | 标题（`title` 占位槽） |
| `005_process_architecture.svg` | QYF 2.0 Content | content | Content | 流程架构说明，展示输入、策略配置、反馈与服务目录。 | 标题（`title` 占位槽） |
| `006_module_breakdown.svg` | QYF 2.0 Content | content | Content | 关键模块拆解图，适合模块、接口、数据源和输出关系说明。 | 标题（`title` 占位槽） |
| `007_data_flow.svg` | QYF 2.0 Content | content | Content | 数据链路设计，展示采集、处理、发布和应用反馈。 | 标题（`title` 占位槽） |
| `008_roadmap.svg` | QYF 2.0 Content | content | Content | 阶段规划页，结合阶段重点、成果和验收标准。 | 标题（`title` 占位槽） |
| `008b_technical_interface_table.svg` | QYF 2.0 Table Content | content_table | Native Table Content | 原生表格示例，接口与架构边界明细；包含 `data-pptx-native="table"` 元数据，可作为原生 PowerPoint 表格示范。 | 标题（`title` 占位槽） |
| `009_ending.svg` | QYF 2.0 Brand | closing | Closing | 结束页，山脉背景和 THANK YOU 收尾。 | 标题（`title` 占位槽） |

## VI. Assets

图片资产位于 `images/`，SVG 通过 `../images/<file>` 引用。常见复用资产包括 `qyf_bg.png`、`qyf_cover_wave.png`、`qyf_cover_ring.png`、`qyf_cover_tower.png`、`qyf_logo_compact.png` 与 `qyf_logo_wide.png`；页面专属图标和插图沿用导入资产名以保持源几何。

## VII. Placeholder Overrides

QYF 组件页保留源模板示例文字而不是通篇 `{{...}}` 占位符：下游选择最接近的页面后直接替换文字并保持组件对齐。`placeholders:` frontmatter 显式声明各页类型没有额外占位符词汇，避免默认提示；内容页仍提供 `title` 占位槽。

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
