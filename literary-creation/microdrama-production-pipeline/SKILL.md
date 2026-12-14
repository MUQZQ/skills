---
name: microdrama-production-pipeline
description: >
  AI 竖屏短剧/微短剧的视频生产流水线方法论与可执行台账设计。当用户要为小说或剧本搭建
  从分镜到出片的流水线、制作分镜台账（shot manifest）、设计镜头状态机与生成任务跟踪、
  做参考资产就绪门禁、编写只读校验脚本、统计重做倍数与生成成本，或把即梦、火山方舟等
  视频生成接入批量时使用。负责把散文式流程沉淀为可跟踪、可校验、可接 API 的数据层；
  不写正文、不做平台送审分发、不替项目决定冻结设定。
---

# 微短剧生产流水线

## 使命与边界

把“剧本→分镜→出片”的散文流程，沉淀成一条可跟踪、可校验、可接 API 的数据流水线：

canon/剧本 → 分镜表 → 机器可读台账 → 镜头状态机 → 参考资产门禁 → 只读校验 →
生成/轮询/下载 → 质检挑片 → 成本复盘 → 交付。

- 负责：生产数据层与校验设计、单集台账、状态与任务跟踪、资产就绪门禁、成本口径、批量生成对接点。
- 不负责：正文创作与 canon 变更（交项目本地写作 Skill）、平台送审与分发、生成媒体本身、替用户决定冻结设定。
- 迁移：适用于任何“按镜头生成”的 AI 视频项目；以项目自带 canon、资产与写作生命周期为准，本 Skill 只补生产数据层。

## 核心模型（分层）

| 层 | 作用 | 产物 |
|---|---|---|
| 源 | 一个镜头一个叙事任务 | 正式脚本/分镜/剧集卡 |
| 台账 | 逐镜头状态与资产引用 | `data/episodes/SxxEyy.manifest.json` |
| 状态机 | 生成与质检阶段 | status + task_id + result_path + qa |
| 资产门禁 | 核对角色、场景、道具及镜头状态 | 明确版本、实际文件、视角限制、待补项 |
| 校验 | 只读结构/引用/时间/状态 | 校验脚本与测试 |
| 生成 | 提交、轮询、下载、重做 | task_id / attempts / result_path |
| 成本 | 含废片估重做 | rework_multiple = 生成秒数÷采用秒数 |

## 铁律速查

| 规则 | 内容 | 违反后果 |
|---|---|---|
| R0 | 一镜一叙事任务（地理/威胁/反应/选择/结果/信息） | 画面漂亮但动作不可读 |
| R1 | 先锁资产再生运动镜头；只引用显式版本，禁 latest；draft/planned 只可预览 | 角色漂移、跨镜不一致 |
| R2 | 结构/引用校验与资产生效分离：仓库校验不被 draft 卡死，生产前门禁再拦 | 要么校验永远红，要么草稿冒充成片 |
| R3 | 状态与必填字段一致：queued→task_id；generated→result_path；qa-pass→reviewer+pass | 状态说谎，追不回任务 |
| R4 | 按供应商当前文档核实结果链接有效期，生成成功即下载并核验本地成果 | 链接过期、成品丢失 |
| R5 | 成本按“含废片生成秒数÷采用秒数”估，不按成片时长×单价 | 低估预算 |
| R6 | 失败镜头单跑；超时先查原任务再决定，避免重复扣费 | 重复计费 |
| R7 | 交付规格与平台门槛先核实；私测不等于可上线 | 按错规格排产 |
| R8 | 文件存在/哈希通过不等于叙事或成片验收；语义 QC 与人工挑片不可省 | 把“有文件”当成“已通过” |

## 台账字段契约

- 顶层：`version`、`episode`、`title`、`status`（planned/storyboard-ready/in-production/edited/final）、
  `target_duration_seconds`、`source_script`、`source_shotlist`、
  `format{aspect_ratio,resolution,model}`、
  `budget{generated_seconds_total,accepted_seconds_total,rework_multiple}`、`shots[]`。
- 镜头：`shot_id`（如 `E01-SH001`）、`start_second`、`duration_seconds`、`narrative_task`、`action`、
  `shot_size`、`location_id`（须已登记，闪回可空）、`flashback`、
  `characters[]`（`CHAR-X/form/version/image_id`）、`props[]`、
  `render_mode`（image-to-video/still/composite/ui-overlay）、`dialogue`、`audio`、
  `status`、采用的本地成果路径，以及 `qa{result,reviewer,notes}`。
- 单独记录每次生成尝试，保留尝试 ID、模型、输入资产版本、提交状态、供应商任务 ID、生成秒数、本地成果路径及审阅结果。一个镜头的多版共用镜头 ID，各自保留证据。项目已有台账时先复用其字段和校验入口。
- 时间从 0 连续，末镜结束等于成片目标时长。成片使用时长与请求生成时长分别记录，复杂动作按可验证的起步、移动和落点拆分，生成时长按当前模型规格核实。
- 文本、UI、手机屏幕等留给后期，不要求模型生成可读文字。

## 镜头状态机

生成镜头从分镜到任务提交、本地素材、审片与锁定。静帧、实拍或后期合成可凭本地素材直接审片。每次生成失败或审片退回时保留该次记录和失败原因，重做新建尝试。

| 状态 | 必填 |
|---|---|
| planned | task_id 空、qa.result=pending |
| queued / generating | task_id |
| generated | task_id、result_path |
| qa-pass / locked | 已采用的本地产物、qa.result=pass、qa.reviewer，生成素材关联对应尝试 |
| qa-fail / redo | 退回原因与对应素材或失败任务；准备新尝试时保留历史 |

## 工作流

1. 建源与镜头表：读 canon/剧集卡/脚本，按“一镜一任务”落镜头与成片秒数，标资产与地点。
2. 引用本作品的风格基准和版本，按[风格与预演验收](references/creation-system.md#风格与预演验收)把脚本转成镜头任务。先用关键帧和临时声轨预演代表性场面，再进入正式生成。记录采用及退回原因。试镜可用于验证风格与工艺；批量生成须有已确认的作品风格和通过审阅的预演证据。项目需要自动化时，将已试用的字段固化为机器可读台账和契约。
3. 资产门禁：参考图/场景须 reference-ready；角色引用显式版本+图片 ID，禁 latest；当前伤势/情绪取自来源正文。
4. 写只读校验器：见下节要点；输出 errors 与 warnings 分离 + 就绪报告（asset_ready、blocked_assets）。
5. 接入项目校验与测试：把台账校验挂进项目校验，配单元测试覆盖未知地点/未知资产/latest/重复 ID/时间不连续/总时长不符/状态缺字段。
6. 同一批参考和剪辑流程在后续剧集可复用后，按授权接批量。提交前记录尝试，收到任务 ID 后立即持久化，查询超时优先查原任务；提交超时且没有任务 ID 时，按供应商能力查任务列表或用已核实的幂等机制恢复，结果不明时暂停该镜头重提。成功即下载并校验可播放性，人工检查身份、比例、方向、光线、道具与剪点。
7. 成本复盘包括废片。重做倍数分母仅计最终采用的生成素材秒数，分母为零时记为未定义。实际成本按账单或供应商当前计费单位计算，可再除以采用秒数得到采用素材的每秒成本。
8. 交付前检查：resolution/model 符合平台；状态与文件齐；语义 QC 通过。

## 校验器设计要点

- 只读、无副作用：不生成媒体、不调 API、不改状态。
- errors 与 warnings 分离：结构/引用/时间/状态硬错误 fail；时长>5s、预算倍数不符等给警告。
- 资产引用解析只查“是否登记到某版本某图片”，字节与 reference-ready 由资产模块单独校验，避免重复解码。
- 强制时间连续、总时长对齐、shot_id 唯一且集号匹配、地点已登记、禁止 latest。
- 状态—必填字段一致性单独校验，避免“状态说谎”。

## 优秀实践参考

| 实践 | 通行做法 | 落地 |
|---|---|---|
| 分镜—动态预演—正式渲染 | story reel/animatic→previz→final | 先临时配音卡节奏，再生成运动镜头 |
| 资产先锁定再做动画 | lock assets before animation | reference-ready 门禁 + 显式版本 |
| 镜头级版本与任务号 | ShotGrid/ftrack 式审片状态 | shot_id+task_id+attempts+qa |
| 剪辑先定、生成后追 | editorial-driven，EDL/XML 往返 | 先粗剪定节奏，再回填镜头 |
| 成本/可用成片秒 | cost per finished second | rework_multiple 含废片 |
| 常态化挑片 | dailies/review | qa-pass/qa-fail 逐镜过 |
| 交付规格先行 | deliverable spec first | 先核实平台门槛再排产 |

## 降低废片

废片多来自未预演就生成、参考不合格、一镜多动作、把文字交给模型。按杠杆先做不花积分的准备（预演、锁资产、拆短镜、锁首帧、文字后期），再花积分。原因→对策清单与低成本首镜流程见 `references/reduce-rework.md`。

## 即梦桌面端出片通道

需要用已登录的「即梦 AI」桌面端本地 Agent 批量出图/出片并落到指定画布时，按 `references/jimeng-desktop-agent-channel.md` 操作：动态发现回环端口、`submit_input` 的 `input.parts` 结构、从画布 URL 取 `project_id`、`canvas_video_generate`/`canvas_tasks` 流程，以及积分确认的 `confirmation_requested` 回复字段（`decision=confirm` + 逐项 `approved_credits`）。每次报价仍须先与用户确认额度。

## 端到端创作体系

从点子/小说到可送审竖屏成片的六层结构（事实基座→文本→分镜与资产→画面生成→声音与剪辑→质检送审），每层产物、门禁与分工见 `references/creation-system.md`。审美与合规由人拍板，工程与重复交给 AI。按作品风格锁定资产，按场面的动作、表演和信息安排剪点。

## 生态项目与案例

可接入本流水线的开源项目（剪映草稿自动化、自动卡节奏/解说配音、一键成片、画面模型）及成片案例，见 `references/eco-projects.md`。优先采用：`pyJianYingDraft` / `capcut-cli` 做剪映草稿脚本化，`NarratoAI` / `video-recap-skills` 借解说配音思路。第三方代码采用前核实许可证与兼容性，运行前征得用户同意。

## 实战反例

| 想法 | 现实 | 规则 |
|---|---|---|
| “卡片写了就直接生成” | 资产与状态未门禁，必漂移 | R1、R2 |
| “草稿图也能批量” | draft 只可预览，生成会崩识别特征 | R1 |
| “有文件就算通过” | 文件/哈希不判剧情与连续性 | R8 |
| “按成片时长乘单价算预算” | 忽略废片，严重低估 | R5 |
| “超时了再提一次” | 可能重复扣费，先查原任务 | R6 |

## 案例与证据

- 《重生螳螂，觉醒无限吞噬进化》主创访谈提到压缩接受变虫的过程，把篇幅留给角色互动。用预演比较开场何时进入冲突与关系，具体题材和剧情按本项目创作。[主创访谈](https://cp.newrank.cn/article/detail/34891)
- 《发配边关，罪妻开荒养出战神》主创采访提到小批试做与反复修站位、字幕、生活场景。把观众指出的穿帮定位到镜头和版本，在下一轮审片复查。[主创采访](https://hb.dzwww.com/b/p4yw8pCV8G2.html)
- 《虫生》首集实践验证了逐镜台账、时长检查和草稿资产阻塞提示。即梦试镜、剪映成片、方舟批量与红果送审分别取实际运行证据。模型版本、分辨率、链接时效、计费和平台账号门槛由当前官方文档与实际账号核实。[方舟视频生成文档](https://docs.volcengine.com/docs/ark/video-generation-tutorial)

## 输出

按授权给出当前阶段的产物路径与证据。手工试做至少有分镜台账、可用参考或具体缺项，以及预演和挑片记录。工程化阶段补只读校验及必要回归测试。每次交接标明已完成镜头、仍受阻镜头及恢复条件，并据实记录生成、成片和送审进度。
