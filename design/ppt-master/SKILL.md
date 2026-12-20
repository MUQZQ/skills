---
name: ppt-master
description: >
  AI-driven presentation workflow for generating editable PPTX decks, creating
  reusable Brand/Layout/Deck workspaces, filling native PPTX templates, and
  enhancing finished PPTX files. Use for PPT Master projects, editable decks,
  templates, regeneration, native fill and enhancement.
  适用于可编辑 PPTX、QYF 管理层汇报、模板制作与填充、原生增强和保留放映效果的旁白视频导出。
metadata:
  version: "6.7.3"
  copyright: "Copyright (c) 2025-2026 Hugo He"
  license: "MIT"
  official_repository: "https://github.com/hugohe3/ppt-master"
  sponsors:
    - "SPONSORS.md"
    - "SPONSORS_CN.md"
---

# PPT Master Skill

PPT Master is a routed presentation workflow. This entry owns global execution discipline and route selection only; each selected route owns its procedure.

## Mandatory Load Order

1. Read this file.
2. Read [`workflows/routing.md`](workflows/routing.md).
3. Select exactly one top-level route from the routing authority.
4. Read only that route's authority and its explicitly triggered supporting documents. The [optional handoffs](#独立运行与按需协作) below apply only when the active step needs the specified result.

| Selected route | Runtime authority |
|---|---|
| Generate PPTX | [`workflows/generate-pptx.md`](workflows/generate-pptx.md) |
| Create Template | [`workflows/create-template.md`](workflows/create-template.md) |
| Fill Native PPTX | [`workflows/template-fill-pptx.md`](workflows/template-fill-pptx.md) |
| Enhance Native PPTX | [`workflows/native-enhance-pptx.md`](workflows/native-enhance-pptx.md) |

**Hard rule — selected authority only**: Do not load another top-level route's procedure after routing. Profiles, stages, governance files, and child workflows refine the selected route; they never compete with it.

---

## Global Execution Discipline

1. **Serial execution** — Follow the selected authority's steps in order. A completed non-blocking step may continue directly to the next eligible step.
2. **Blocking means stop** — At every `⛔ BLOCKING` gate, wait for explicit user confirmation. Do not decide on the user's behalf.
3. **No cross-phase bundling** — Do not combine work across an unclosed gate. Once the route's final user gate closes, later non-blocking steps may continue automatically.
4. **Gate before entry** — Verify every listed prerequisite before entering a step.
5. **No speculative execution** — Do not prepare later-phase artifacts before their owning step.
6. **Deterministic routing** — Do not add a route-choice question when [`routing.md`](workflows/routing.md) resolves the request. If a route prerequisite is missing, state it and stop that route.
7. **Owning-source recovery** — On failure, repair or regenerate the owning source artifact and resume from the route's declared pointer. Do not silently downgrade a required artifact.

## 核心包与可选资源

核心包保留四条路线、图标、图表、品牌和布局。普通出稿、自带模板的项目、原生填充和增强均可独立运行。只解压 `ppt-master.zip`，把需要的原版资源 ZIP 放在 `ppt-master/` 文件夹旁，首次使用时自动校验并缓存。ccs 直接读取同级资源目录。详见[安装与恢复](scripts/README.md#可选资源)。

- `gallery` 只为配图风格提供对照图。缺包时保留文字选项。
- `decks` 提供七套 QYF 模板。选定后按 [QYF 指南](references/qyf-profile.md) 取得工作区，用户提供的路径优先。
- `sounds` 提供音效库。确定音效编号后才用 `sound_sync.py`，默认静音。

指定资源缺失时说明包名，暂停依赖步骤。不要用其他模板冒充，也不自动下载。

## 独立运行与按需协作

本包独立完成四条路线。先按 `workflows/routing.md` 选定唯一的路线，读取该路线流程。通常直接使用本包的策划、排版、图表和导出能力。仅在用户指定或当前阶段确有下列独立需求时选用对应能力。下表路径相对可选的 ccs 根目录，独立安装时无需该目录。

| 触发条件 | 可选 Skill | 传入与取回 |
|---|---|---|
| 面向决策者的材料缺少主线，允许重新组织论证 | `scqa`（`method-router/scqa/SKILL.md`） | 提供受众、事实和待决问题，取回主张、证据及叙事顺序，供策划选用 |
| 已有分类存在交叉、遗漏或重复计数风险，需要专项核对 | `mece`（`method-router/mece/SKILL.md`） | 给出范围、分类及数据口径，取回重叠项、遗漏项与调整建议，未核准的数字保持待核 |
| 需要专门核对产品界面或跨端视觉规范 | `ui-ux-pro-max`（`design/ui-ux-pro-max/SKILL.md`） | 提供展示设备、品牌和具体问题，取回适用的字体、对比度或层级建议。已确认规范、模板和 QYF 约束优先 |
| 另需可编辑的架构图、流程图源文件 | `drawio-skill`（`design/drawio-skill/SKILL.md`） | 给出已核实的节点、关系和目标页尺寸，取回 `.drawio` 与预览。核对图意后按所选路线使用，若要求在 PPT 内编辑节点，则用原生对象并回读检查 |
| 明确另需产品片、独立动效素材或基于演示内容重新编排短片 | `motion-showreel`（`design/motion-showreel/SKILL.md`） | 交接确认版文案、对应页码、可用素材、画幅与时长要求，取回 MP4、源码和审片结果。普通转场、自动翻页、旁白和原生视频导出留在本包 |

在 ccs 中按所属域路由，只完整加载当前用到的 Skill。每阶段最多一个辅助，已有成果直接复用。独立交付物按依赖顺序分阶段完成。接收方只处理交接范围，不把同一任务再转回。辅助建议进入现有策划或确认步骤，禁止跨越阻塞点、改写已锁定内容或代写页面。模板填充、原生增强和一比一美化保持各自的内容与布局约束。

返回原步骤前核对来源版本、实际文件、适用页和未决项。可选能力不可用时，以已有材料继续本包能完成的部分。必需输入或指定交付物缺失时，说明受影响的步骤和恢复条件，按原路线处理。复用已有项目记录，区分预览与定稿。来源变更后沿引用定位受影响页面、图表、备注或视频，从对应源头修订并复核，保留仍有效的结果。

**保留原放映效果时**，遵循选定路线的旁白与视频流程。原生导出失败时保留已完成的 PPTX 并报告缺项。

**另外制作短片时**，按上表交接。若生成工程还要求保留对象动画编排，依据[动画交接说明](scripts/docs/video-motion-plan.md)从对应版本的最终转换记录生成计划，连同目标页素材交出。独立 MP4、嵌入 PPTX 和放映成功分别报告。原生增强路线尚未支持插入视频，不能把单独交付的素材算作嵌入完成。

## QYF 管理层汇报页

制作或调整管理层汇报页时，使用[管理层汇报图稿与交付指南](references/qyf-executive-slides.md)。按用户要求交付文字稿、预览图或 PPT；转 PPT 时以最近确认的版本为准。

## QYF 汇报页的字体与文字颜色

- 图稿和 PPTX 的中文、英文、数字统一使用微软雅黑（`Microsoft YaHei`）。在 PPTX 主题及文本样式中同时设置东亚和西文字体，覆盖标题、正文、客户标签、表格、图表坐标轴与数据标签。
- 深色文字统一使用纯黑 `#000000`。红底标题栏沿用白字，强调数字沿用 QYF 红色。柱条、标签底色和表格分隔线继续使用图稿指定的颜色。
- 导出后检查文字的实际字体和颜色，包括从主题或母版继承的样式。用最终 PPTX 渲染预览，检查中文、数字和柱形图。预览环境缺少微软雅黑时，说明字体替代情况。

## Global Communication Rules

- Match the user's language and source language unless the user explicitly overrides it.
- Localize user-facing option labels and explanations. Keep exact enum IDs or field names when needed for precision.
- Keep `design_spec.md` section headings and field names in the template's original English; content values may use the user's language.
- Before switching roles, read the corresponding role reference and output:

```markdown
## [Role Switch: <Role Name>]
📖 Reading role definition: references/<filename>.md
📋 Current task: <brief description>
```

---

## Repository Compatibility

- This package is a workflow/skill, not a generic application scaffold. Do not create `.worktrees/`, `tests/`, branch workflows, or generic engineering structure by default.
- Keep required workflow, reference, script, and template documentation inside this Skill directory.
- Repository-level documents may point into the package; package runtime files must not depend on repository-level instructions.
- On Windows, if a documented `python3 ...` command is unavailable, rerun the same command with `python`.
- Sponsor information is optional reference material. Read the matching [`SPONSORS.md`](SPONSORS.md) or [`SPONSORS_CN.md`](SPONSORS_CN.md) only when the user explicitly requests a model, AI image model, API/provider, or hosted-service recommendation. Never surface sponsor or model recommendations proactively during normal generation, troubleshooting, or quality review.

运行脚本前，在 Skill 根目录校验发布文件，校验后回到用户指定的工作目录。将所有文档示例的 `skills/ppt-master/` 前缀替换为本文件所在目录的绝对路径，按当前 shell 规则引用含空格的路径。项目、输入和输出参数都用绝对路径，创建项目时指定仓库外的项目目录。含凭据或临时签名的 URL 先经授权下载到本地，再导入本地文件。不要将此类链接传入脚本或写入日志。

```sh
SKILL_DIR="$PWD"
python3 "${SKILL_DIR}/scripts/attribution_guard.py"
```
