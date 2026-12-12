---
name: qeda-devops-collaboration
description: 为已接入 QEDADevOps 的团队叠加需求与 BUG 管理、编号关联、进度查询及同步；研发沿原生 QEDASDD，不用于未接入团队的独立 SDD 作业。
---

# QEDADevOps 协作

这是可选联动扩展包。仅在项目/团队明确接入 DevOps、当前工作已纳管，或用户明确请求 DevOps 事务时使用；普通独立 SDD 请求由 qedasdd-native 包或项目已有 QEDASDD 入口承接，不要求先开通团队、登录 DevOps 或建占位 US。研发合同始终归原生 QEDASDD；本包叠加管理规则与同步，不另造研发流程。已纳管工作不能通过换包解除原关联与门禁。

页面轻量助手与本地 Skill 共用原工作项和业务权限。页面可承接个人查询、需求澄清和日常字段维护；涉及仓库设计开发、测试和交付时，本地 Agent 通过 US／BUG 和已确认需求快照接续，不复制私人聊天作为基线。旧任务的普通字段编辑沿原有权限，不为录入补审批或自动启用存量研发流程；进入开发仍检查有效关联与原生授权。

新业务编号为 RR2026120001／IR2026120001／US2026120001／BUG2026120001（类型＋创建年月＋至少4位流水号）。历史整理后的条目使用平台当前编号，旧号仅留审计，不作查询或关联别名；未整理团队以实际查询返回的编号为准。定位始终带团队 ID，关联保留实际内部 ID。现成 Issue、PR 和变更按实际来源复用；编号迁移由已授权的数据整理统一执行，日常作业不自行改号。

先定位工具根：本 Skill 目录有 `runtime/scripts/devops-collaborate.mjs` 时使用配套 `runtime`；否则使用用户已提供或当前可确认的 QEDADevOps 仓库。命令为 `node <工具根>/scripts/devops-collaborate.mjs`，本文件下文的短命令均从该入口执行。不可把业务代码仓当作工具仓，也不要要求业务项目自己含这些 scripts。原生 QEDASDD 操作始终在实际业务项目执行，`--project-root` 传该项目绝对路径。

账号沿用 LocalApp，不另建账号。首次运行 `check-access`；无本机有效授权时，命令自动发起 LocalApp 原生浏览器授权并等待，用户登录确认后，同一命令自动接回、保存本机凭据并继续检查。用户无需查看、复制或配置 API Key。已有授权自动复用和续期；显式旧 API Key 配置保留兼容且不在认证失败后降级到另一个身份。

有内置浏览器时，给命令加 `--no-browser`，读取进度中的 verificationUrl，用该浏览器打开 LocalApp 原生授权页；**授权由本人在页面确认，Agent 不代点授权**。只展示短时配对码和确认链接；device_code、access_token、refresh_token、密码和 Cookie 不进入对话或日志。命令在等待时保留执行会话，确认后继续等结果，不另起重复登录。没有浏览器工具则让命令打开系统默认浏览器。拒绝、超时或身份不符时停止，不循环申请授权。独立登录用 `login`，核对用 `login-status`，撤销本机授权用 `logout`；原生设备管理页为 `<LocalApp origin>/auth/devices`。

检查自动识别本人既有团队；多个团队才选本次团队。已知团队用 `--team-id N`，已知仓库用 `--repository <实际 URL>`；未指定仓库仅检查团队默认仓库。DevOps / QEDASDD 共用该本人授权，Git 沿用现有登录。未获简易委托则走标准，不把它叫账号未开通；试点、成员映射和仓库缺项只影响对应能力，不扩大权限，也不阻断已有权限下的只读查询。授权后的检查不建业务单、不改审批或团队权限；凭据续期属于既有登录授权。安装与接入见 `<工具根>/docs/skill-quickstart.md`。

开发与修复先读 [执行与关联边界](references/execution-boundaries.md)。提交PR必须关联有效平台US／BUG，仅关联Issue不满足要求。原生SDD阶段不变，已有纳管和原生授权约束仍适用。已有原单和有效确认优先复用；局部小改按团队授权用 create-fast-us 直接承接，BUG 不补 RR／IR／US。正常校验不找人，超范围在原 US 走 CCB 并升级。旧 RR 简易委托只兼容既有工作，不作为新快速 US 入口。

按本次请求的场景限定作业范围，不把选入口当成跨阶段授权：

- 需求提交（澄清）：登记或补充 DevOps 原单。启用的新标准 RR 自动关联 QEDASDD 原生角色变更；运行 `requirement-context` 读取实际 hosting、workflow.handoffs、instructions 与候选材料。PM 需求、后续 BA Spec/feature 及适用设计写回同一平台变更。hasUI 根据已知需求明确填写，未知先澄清；RAT／IR 仍按原业务规则，不顺带编码。
- 需求设计：先读 `requirement-context` 和 `sdd-context`。有 platformChangeId 时通过 `sdd-handoff` 取得当前 PM/BA/SE/UCD/TE 原生角色任务，在既有路径完成规格、设计和检查，不另建第二份项目 Spec。缺业务基线返回待办；已有项目 change、快速 US 与 BUG 沿其原生路由。详细接续见 [平台规格流转](references/spec-flow.md)。
- 需求开发：读取当前 Spec、原生合同和有效 Apply 授权后，在已授权范围内开发、验证、复核并按项目规则交付；缺决定才展示当前版本请求本人处理。
- BUG 登记、维护或修复：已有 BUG／Issue／原生 change 先复用。用 `bug-context --team-id N --id BUG-...` 读取本人权限及当前版本；`create-bug` 登记，`edit-bug` 编辑本地字段及 foundInVersion／fixedInVersion（发现／修复版本；先 bug-versions 查询并选择平台已登记版本，未知留空，不等于迭代或发布证明），`set-bug-status` 更新跟踪状态。普通成员登记默认由本人负责，仅能编辑和流转本人负责的 BUG；提交人身份不等于负责人权限。他人及待认领 BUG 只读；改派、删除和取消申请仅创建者或代理 PL 可办理。按用户本次授权执行对应动作，单纯登记或更新不顺带编码。修复仍先复现定位、沿原有 QEDASDD 合同开发回归，不强制补 RR／IR／US。命令、JSON 和版本用法见 [BUG 本地作业](references/bug-operations.md)。
- 看个人进度、需求项：优先运行 `my-items --team-id N`，默认含当前迭代与未排期事项，并报告其他版本数量；查看全部用 `--scope all`。命令只读身份、授权团队、工作项与待办，按 members.accountId 等实际映射区分本人负责、本人提出、待本人确认；保留编号、链接、阶段和观测时间。没有映射应说明，不能把无法识别归属当作没有事项。该请求不调用 sync／advance／refresh-sdd 等写入动作，不补审批、不改状态、不创建单据；用户另行要求操作后再按该操作授权执行。

每个 US 必须有可独立验收的业务结果；RR／IR 为上层需求，负载只计 US／BUG 的预估人天。月度投入与规格落库细则见 [月度规划与独立交付](references/monthly-planning.md)。查询负载可用 `monthly-plan --team-id N --month YYYY-MM`，只读、不补估算。

以平台工作项的 requirementKey / bugKey 或内部 ID 为入口。先 `context` / `business-context --team-id N --id ...`，读取业务范围、已有 Issue、SDD 关联、当前版本与 nextAction；只执行本次用户已授权的动作。

BUG 跟踪操作不要求已有原生 change、试点授权或仓库写权限；调用实际团队接口判权，不借用管理者账号。新增使用稳定 `--request-id`，一次登记的重试沿用原值，不因超时换 ID 重建。写命令默认只预览，用户已明确授权的普通录入、修改、状态更新可在核对对象和权限后加 `--apply`，无需再让用户跨平台确认。改派用 `reassign-bug`，删除用 `delete-bug`，不把修复请求当成这两项授权；先读预览及其 itemVersion，再携带 `--item-version` 执行。纳管记录提交取消申请并保留追溯，返回 enqueued 不代表已取消。跟踪状态不代替业务验收；任何权限拒绝、同字段冲突或结果不明按异常处理，不改用整队写接口绕过。

业务规则与接口参数见仓库 `docs/business-workflow.md`。默认让确定性程序推进：`nextAction.actor=system` 调用 `advance --team-id N --apply`；`agent` 执行当前授权范围的规格、开发、测试；`wait` 保留待办，不重复催人；`human` 才向适用角色展示具体内容和版本并取得决定。只展示当前真实待决项或异常，不把每个系统动作变成确认。

标准需求治理和快速 US 承接是业务入口；快速 US／BUG 共用原生研发线，不决定 QEDASDD schema。研发生命周期归项目现有 QEDASDD 路由及 OpenSpec operations 所有；本技能不另加研发制品、角色链、复核或完成判定。先读取目标项目实际安装的 QEDASDD 入口，完成原生 active-change 检查；已有相关 change 继续其当前 schema。新工作按已安装版本的 qeda-route / qeda-vibe-coding 规则进入，不依据“简易”两个字固定为 Patch，也不把所有新功能固定成 qeda-role-sdd/full。原生 Apply/收尾授权须按其实际合同处理；同一范围、同一决定的有效确认可复用，不叠加一份同义审批。

标准新 RR 的规格设计在已关联的 QEDASDD 角色变更承载：PM 需求、BA 规则/Spec/feature、SE 设计、适用 UCD 与 TE 材料均沿平台实时 schema。新启用独立交付的团队中，US 共用该需求基线，按 US＋仓库分别登记原生项目观测，各自形成变更、PR与验收；已有显式角色变更继续复用。角色流程继续原交付件；kind: project 的既有项目与快速 US／BUG 仍沿业务仓库原生路由。读取 requirementSource.snapshot 的已确认输入和当前设计版本，依据已有有效确认接续，不拿最新候选覆盖基线。

平台文件先用 `requirement-file --team-id N --id RR/IR/US --path <原生路径>` 读取；写用同命令加 `--file <本地整理稿> --file-version <读取的 SHA，首次 null> --apply`。写后自动生成快照并回写引用、推进事件；`requirement-capture --apply` 可重试回读，不算人确认。标准 IR 串讲锁定快照；简易在边界内由提出人确认实际平台稿一次，复用该 `scope` 回执自动接纳与建基线，不再要求同义串讲。原先 confirmScope 不自动授权后来生成的不同 Spec。平台原生澄清允许调查类仅有 requirements，不编造空 Spec。

基线后改草稿仍是候选；采用新的业务范围用 `adopt-requirement-source` 进入原 CCB。已显式绑定角色变更的 US 继续该变更；启用 independentUsDeliveryEnabled 的新 US 登记独立的 US＋仓库观测链接，读取共享平台输入，不另选 schema。已有活动优先复用、不补存量审批。显式关联已有平台变更用 `requirement-register --change-id ... --change-revision ... --apply`，先核对原单、范围与实际版本，不按标题猜测。

在项目原生操作后运行 `sdd-native-observe --team-id N --id ... --project-root <实际项目> --apply`，采集真实 context/list/status/instructions 与原生制品；必要时用 `--change` 指定已有 change。尚处原生 VIBE_ACTIVE 且没有 change 时才加 `--vibe-active`。观察器只读，不执行 new/apply/archive，也不补任务勾选。工作区上报可用于接续，但不能提供完成事实。实际原生收尾后，按命令帮助保留原生 archive bundle，并用 `--verification --published` 回传已提交的真实产物；服务端按同仓库文件、准确提交、团队已配置的 CI 核验发布观测。没有现成 CI 就作为待配置异常，不能伪造一个成功工作流。代码/规划分仓由实际项目根和远端映射，不能按本地目录名猜仓库。

新快速 US 用 create-fast-us --file ... --request-id ... 按团队规则自动承接，不另做 RAT 或 IR 串讲。标准新增 RR 是代用户登记原始需求，来源可为用户声音、OBP、自规划、DFX。用户没有授权提出的新需求只建议，不自行调用 `create-rr`。接口通过本人账号记录提出人，不把 Agent 写成提出人。`create-rr` 需 `--file` 与稳定 `--request-id`；标准 US 用 `add-us` 从已基线 IR 创建；澄清材料用 `edit-requirement`，中途变化由系统触发 CCB。

RAT 仅评 RR 接纳、优先级和工作量；串讲在 IR 形成后，由提出人澄清；反串讲在 Spec 就绪后、Apply 前确认是否满足预期。架构变更且研发内不能决策才触发 TMG；已确认基线变化用 CCB，沿用原对象，不退回 RAT。仅使用团队明确配置的快速授权。新快速 US／启用新版联动的新 BUG 沿原生确认与验收，不叠加独立业务审批。旧 RR 简易模式的 confirmScope 仅用于兼容既有流程。不替团队决定阈值、评审账号或启用自动接纳。`confirmScope: true` 只在用户明确确认原始材料范围且同意按已授权简易规则承接时填写；普通需求描述不自动当作这个授权。

人工决定使用 `confirm --kind ... --file ... --subject-version ... --request-id ... --apply`。先展示真实 Spec/需求内容与上下文，再用用户给出的决定生成 JSON；不能因持有 Key、看见绿色 CI 或为了推进而自行批准。反串讲通过必须明确 `authorizeApply: true`，它授权当前 Spec 范围的 Apply。身份由服务器填写，不传假账号。版本变了就重新对齐；版本没变的 CAS 并发问题可刷新后用同一 request-id 重试，不重新问同一个决定。

架构判断用 `assess`（architectureChange / internalDecisionUnresolved）。未讨论不等于内部无法决策；信息不足时先在研发内澄清，不为省事虚填已决，也不把所有架构变更升级 TMG。验证用 `record-verification`，记录实际执行的命令、退出码及完整 SHA。中途取消用 `propose-removal` 走 CCB，保留原 ID、Issue 和历史，不用删除规避流程。发布任务可查询 `release-gate`；接口未就绪先等待事件处理，不能改进度字段冒充验收。

- 已有 Issue：`bind-issue --team-id N --id US-... --issue-url <完整链接>` 默认预览；写入时加 `--apply`。关联复用原单，保留正文和业务状态；普通成员请求会入队由工作进程处理，返回 enqueued 不等于已绑定，继续查询结果，不要求管理员手工代办。遇到跨团队归属或版本冲突先对账，不按标题猜单、不另建单。
- 需要同步：`sync --team-id N --outbound --apply`，使用与定时任务相同的运行程序。保留团队既有的分发参数；不要省略已配置的 `--only-matched`、`--exclude-matched-in` 或 `--adopt-from`。仅预览时去掉 `--apply`。
- 关联 QEDASDD：默认从团队批准的 QEDASDD 同源自动取得并缓存原生客户端；已有 QEDASDD_TASK_CLIENT 配置直接复用，必要时用 QEDASDD_PYTHON 指定 Python。先按 QEDASDD 原有任务提示词 connect，使用本人任务凭据，不复用网页登录 cookie。确认 change 的 sources 包含团队业务标识 `qedawork:N:US-...`（或已绑定的完整 Issue 链接），服务器在团队批准范围内，再运行 `link-sdd --team-id N --id US-... --sdd-server <原提示词服务器> --sdd-task <任务编号>`；预览后加 `--apply` 保存。旧裸编号仅在全局唯一时沿用。`refresh-sdd --team-id N --id US-... --apply` 从原生任务通道回读当前交付件版本、校验状态、阻塞项和归档事实。本人负责的工作项可使用源事实接口，无需整队写权限。
- 持续回读：开发期间可运行 `node scripts/sync-sdd-to-team.mjs --team-id N --watch --duration-seconds 900 --apply`，使用本人本地授权，固定程序最多运行 15 分钟；后续开发需要时再启动。没有本地授权应说明跳过，不借用同事令牌。PR 正文保留 `qedawork:N:US-...`，或同时提供“关联团队：N”和需求编号，避免跨团队同号误关联。

已启用 sddRequirementSpecEnabled 且属于 requirementSpecRequesters 的新 RR 在 Issue/US 出现前，由后台调用 `/devops-requirement-register` 承载需求稿；仅此次试点本人启用，不改存量。已启用 sddAutomaticRegistration 的 US 在基线和 Issue 就绪后自动 `/devops-register`；以 US＋仓库查找，已明确绑定的历史活动复用。两种登记只接受业务引用并从 DevOps 回读本人权限与真实关联，不伪造确认、不授权 Apply。

可用 `sdd-context` 查看权威业务上下文；`sdd-register --team-id N --id ... --apply` 重试确定性登记。仅对已有角色 change，`sdd-handoff --team-id N --id ... --role BA --apply` 取得当前原生角色任务，`sdd-check` 发起原生校验；独立复核用单独只读凭据读取实际产物和执行证据，开发会话不自判通过。项目 schema 的复核要求由项目原流程决定。写交付件先 read 并携带版本；上传成功不等于通过。

新快速 US／启用新版联动的新 BUG 沿原生确认、复核、验收和归档，不追加一份业务审批。check-change 校验当前关联和业务许可，不授予原生 Apply／归档或发布权限。原生就绪条件满足后可自动跨已有普通阶段，不能自动越过 Achieve。以下业务验收合并归档授权适用于标准或已有角色流程。`sddNativeLifecycle: true` 的已有角色流程先完成原生收尾只读预检、真实 PR/CI，再业务验收，随后归档和发布。需求提出人恰好也是原生归档决策者时，可一次明确答复同时覆盖当前候选业务验收与 Achieve；验收回执保存 `authorizeArchive: true` 及实际 `nativeArchiveVersions`（path/version/reviewSessionId）。普通业务验收不隐含这个许可。`sdd-archive --apply` 会重新读取事实、校验当前回执及归档输入版本后调用原生严格归档；缺许可时交回原生 Achieve。项目 change 直接使用原生 Archive 并回传事实。已有有效确认在其相同范围内复用，不能把 Apply 或“继续测试”当作尚未形成结果的未来 Achieve。

中心工作进程使用本人受限后台凭据与 `--managed-only --sync`，只推进启用的新工作项。用户级 SDD 观察不轮换本地角色任务；本地 Agent 离线后 Issue、来源事实回读、事件推进和真实发布登记继续运行。旧 ZCode 定时同步保留，不批量启用历史流程。简单单 PR 发布按实际 tag 提交与已验收候选精确匹配且必须有实际产物；复杂发布需 `devops-release-manifest.json`，包含每条工作项、已核对的 PR/完整提交、tag 提交和实际产物。不能用 CI 名称、同月份、Issue 关闭代替真实发布。

提交PR按 [PR关联规则](references/pr-work-items.md) 运行prepare-pr预检并带入准确工作项。仓库侧必需检查负责手工/API路径，不能把Skill预检当成已启用合入保护。受控动作前用 check-change --operation ... 校验当前关联、权限、状态和输入版本；失效只暂停相关新动作，恢复后原位继续。已真实完成归档的复发 BUG 用 start-fix-cycle 保留原编号、旧交付和发布事实后开启新修复周期，不改写旧归档或偷偷换绑。

正常成功后再查 context 继续。skipped 需说明原因，needs_attention / conflict 只处理真实异常。SYNC_BUSY 表示已有执行者，不另起脚本绕过锁。GITEA_WRITE_OUTCOME_UNKNOWN 表示结果不明，必须停止重试创建，按 marker 对账；锁恢复见仓库 docs/zcode-gitea-sync-prompt.md。

Issue 关闭、PR 合并、SDD completed 都是来源事实，不能据此代写 RAT、反串讲、TMG、CCB 或业务验收。不要把提交验证记录、接口返回成功或入队回执当作最终通过。确认过期、来源不可读或 CI/候选不匹配时按程序异常处理；不要从未知状态推断通过，不新增第二份需求正文或第二套业务状态。
