# QYF Distribution Profile

**Binding for this distribution.** This skill is a QEDA/QYF internal
distribution of PPT Master. Every artifact it produces is a **QYF-style deck**
unless the user explicitly supplies another brand/style/layout/deck workspace
root or explicitly asks for a different visual system. The QYF profile refines
the selected route; it never replaces the route's procedure, safety gates, or
the upstream attribution contract.

Read this file after `workflows/routing.md` selects a route and before the
route's Stage 1 planning. In the `ppt-master-headless` distribution the
non-interactive profile additionally replaces every user-confirmation gate, so
read that distribution's own profile file as well.

---

## 1. Canonical QYF Deck Library

七套 QYF 工作区位于可选的 `decks` 包。仅查阅[预置索引](../templates/decks/qyf_index.json)选型。用户已提供完整工作区或应用已安装模板时沿用该来源。普通自由设计及原生填充、增强不依赖预置模板。

在所选路线需要使用预置模板并已确定编号后，运行 `python "${SKILL_DIR}/scripts/resource_packs.py" decks <id>`，将输出的工作区根路径传给模板安装步骤。旧版路径 `templates/decks/<id>` 确实存在时优先使用原路径。若该路径已迁移且编号与预置索引完全一致，用同一命令定位。不要扫描目录或猜测近似编号。

要求指定套版时若缺包，按[安装与恢复](../scripts/README.md#可选资源)补齐后从模板安装继续。仅需 QYF 风格、允许自由设计时，可用核心包中的管理层图稿指南和现有品牌材料继续，记录未套用原模板，不虚构标识。下文的模板复用约束只在套用模板时生效。

| Deck id | Use it for |
|---|---|
| `qyf_ppt_html` | Default master library: any QYF business/technical deck that no narrower deck below fits; also the component reference when a narrower deck lacks a page type |
| `group-management-report` | Management/executive updates, business review, KPI snapshot, value summary |
| `rd-technical-blueprint` | Technical architecture review, module breakdown, data flow, technical roadmap, interface table |
| `sales-client-proposal` | Client proposal, solution highlights, scenario solution, value mapping, results showcase |
| `project-review-summary` | Project review, issue analysis, timeline, action plan, risk response, KPI review |
| `rd-product-review` | Product review, capability map, product logic, factor review, decision matrix |
| `group-knowledge-share` | Internal training, knowledge/collaboration sharing, key takeaways, practice checklist |

每套工作区保留 `templates/*.svg`、`templates/design_spec.md` 与 `images/`。七套共用主模板 `qyf_ppt_html/prompt_contract.md`。使用预置派生模板时从输出路径的同级主模板读取这份约束，遵守当前工作区和应用注入的约束。将工作区根目录传入安装步骤，原件保持只读。

### Selection rules

1. 主流程遵循[路由第 7 节](../workflows/routing.md#7-template-name-boundary)。用户明确要求套用的编号可按上述方法定位。仅提及名称或品牌不构成套版请求。
2. 明确要求推荐时，按用途推荐最匹配的模板。混合用途可推荐 `qyf_ppt_html`。交互式路线仅在用户明确选用后定位。
3. 仅在启用了非交互式 QYF 配置时，按其模板决策表确定编号，记录在 `design_spec.md`，再按上述规则定位。已有工作区和指定来源始终优先。
4. Never resolve a bare template name to a non-QYF library entry. A non-QYF
   workspace is used only when the user supplies its explicit root.

---

## 2. QYF Visual Invariants

These invariants override generic style suggestions; they do not override
explicit user instructions.

- **Canvas**: 1280 x 720, `viewBox="0 0 1280 720"`, `canvas_format: ppt169`.
- **Primary theme color**: `#C00000`. Accent set: `#44546A` (slate),
  `#E7E6E6` (panel grey), `#5B9BD5` (blue), `#ED7D31` (orange), `#FFC000`
  (yellow), `#70AD47` (green), `#FFFFFF` (surface). Do not replace the red
  theme with an unrelated palette.
- **Typography**: Chinese title/body stack
  `"Microsoft YaHei", "微软雅黑", Arial, sans-serif`. Use one deck-wide stack;
  a copied QYF page may already declare a more exact stack — keep it.
- **Master chrome** (content pages): `qyf_bg.png` at `opacity=0.5`, a white
  softener at `opacity=0.5`, the `#C00000` title bar (x≈0.07, y≈16.53, 8x37.67),
  title text at x≈17.2 / y≈44.7 / 26.67pt bold, and the lower-right company
  logo (x≈1140.19, y≈670.16, 115.68x31.37). Details and per-page-type rules
  live in the shared master contract described in §1. That
  contract is mandatory and wins over this summary.
- **Density**: QYF pages are compact, structured, internal-business-report
  dense. Do not turn them into airy keynote pages.
- **No blank pages**: build a page by copying the closest QYF prototype page
  and replacing or adapting content; never start from an empty white page and
  never invent a new background, logo, title system, or decorative language.
- **Native tables**: QYF decks carry native-table exemplars
  (`*_table.svg` with `<metadata data-pptx-native="table">`). When the content
  is a real table, keep the native-table marker and metadata so export yields an
  editable PowerPoint table; do not fake tables with hundreds of text boxes.

---

## 3. Icons

- Use the bundled `lucide` library for generic icons:
  `<use data-icon="lucide/<icon-name>" ... />`; the runtime embeds it during
  SVG finalization and PPTX export.
- Primary/accent icons `fill="#C00000"`; supporting icons `fill="#44546A"` or
  `fill="#666666"`. `fill` is the color carrier; do not rely on `stroke` alone.
- Keep `stroke-width="2"` deck-wide unless a page deliberately uses one
  different weight.
- Do not mix generic icon libraries inside a QYF deck. `simple-icons` is only
  for real brand/product logos.

---

## 4. Language and File Conventions

- Default language for QYF internal decks is the user's language; when the user
  writes Chinese, author Chinese content. Keep `design_spec.md` section
  headings and field names in their original English.
- Project layout: sources under `sources/`, SVG pages under `svg_output`,
  exported PPTX under `exports/`, notes under `notes/`. Never write outside the
  project directory and never initialize a sibling project.
- Image and icon references stay relative to the deck workspace
  (`images/...` for deck templates, project images for generated decks).

---

## 5. Desktop Application Contract

The QEDA desktop app already owns workspace initialization, template
selection, output paths, annotations, finalization, and export:

- Never run `project_manager.py init` and never derive a new project directory
  from the user prompt, title, canvas, or date; operate inside the existing
  project only.
- The app injects `prompt_contract.md` (capped at 6000 characters) as the
  authoritative template constraint. Treat it as binding for the run.
- Do not start `confirm_ui`, `svg_editor`, `spec_review`, or live-preview
  servers from inside the desktop app; the app owns the review surface.

## 6. Attribution and Integrity

- Keep the upstream integrity gate (`scripts/attribution_guard.py`), `LICENSE`,
  `SPONSORS.md`, and `SPONSORS_CN.md` intact. Never modify or bypass the gate.
- Sponsor information is optional reference material. Read it only when the
  user explicitly asks for a model/provider recommendation; never surface it
  during normal generation, troubleshooting, or review.

## 集团管理层研发成果单页

为集团负责人整理研发成果，或将多页研发材料合成一页时，使用以下约定。普通技术评审可按需要保留流程细节。

- **先定这页要回答的问题。** 以业务成果组织版面，例如平台多久交付、产品能力提高多少、哪些客户已经试用。用一句话交代做法。讲 AI 研发效能时，点出 AI 实际承担的工作，再给实测结果。单独注明算法效果、交付周期各自的统计口径。
- **把已确认的内容当作排版依据。** 用户说“优化布局”“太空”“突出数字”时，调整位置、比例、字号和层次。保留已确认的主线、指标、客户状态和需要后补的模块。新增截图或成果时，先在所属模块内安排空间，避免它挤掉原有主题。
- **用图形提高信息密度。** 16:9 单页可自由分区。优先放大真实产品截图，把并列指标横排、前后效果做成小柱形图，把调研和落地数量排成一行。上下区共享对齐线，压缩空白较多的区块，把空间让给后续内容。客户名单紧邻对应产品成果，能清晰读完时排成一行。区分平台试用客户和算法试用、迭代、演示客户。
- **沿用 QYF 主题。** 标题复用模板对象及其位置、字号和红条尺寸。密集分区用品牌红（#C00000）底白字栏头、浅色正文和清楚的细边界。用字号、字重和红色强调关键数字，让单位、日期和样本说明退居其次。内容卡片避免额外的装饰竖条。
- **让数字经得起追问。** 复核统计期、单位、分母及数据来源。区别人均和团队、工作日和自然日、均值和中位数、代码净增和 AI 生成量、试用和验收。无法穷尽的独立 Agent 数写可核实的下限。缺少前后对照时用实际交付成果说明效能。缺乏依据的指标省去；用户要自己填写的内容保留可编辑位置，避免用“待统计、待补测”占版面。
- **按用户指定的交付阶段制作。** “先看图”时交付预览图，本轮到此完成。用户明确要求转 PPT 时，以确认的预览为依据制作原生对象。文字、数字、区块和流程线可独立编辑；柱形图使用带数据表的 PowerPoint 图表，编辑数据后柱长与标签随之更新。截图作为独立图片。导出后渲染检查字号、换行、遮挡和标题一致性，并核对图表确实带有可编辑的数据。
