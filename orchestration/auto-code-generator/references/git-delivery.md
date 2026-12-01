# Git 与交付

仅执行已授权的本地提交或外部交付时，读取对应小节及共同的“Git 与外部动作边界”。
本文承接主 Skill 的阶段编号，不是另一套生命周期。无相应授权时不进入这些动作。

### 3.7 增量交付检查点

只有 Git authority 为 `LOCAL_COMMIT` 且 Commit mode 为 `INCREMENTAL_CHECKPOINT` 时，才在 DAG 执行中评估
阶段提交。用户说“分批提交”“阶段性提交”“做完一部分先提交”或明确要求避免最后一次提交过多文件，表示
授权当前任务产生多个本地提交；不推导 push、PR、部署或其他仓库权限。

每次 Sol 完成 3.6 验收后，按以下门禁形成一个完整验收的交付切片：

1. 切片包含一个或多个已满足的底层 task/场景组，提交后自身行为有效、可解释、可回退，不依赖未完成代码
   才能成立；单个 worker 返回、RED/GREEN 中间态或仅部分通过的场景组不合格；
2. 为下一次 commit 从实际 diff 重新计算准确的 `AUTHORIZED_COMMIT_SET`，其中每个文件的全部当前改动只属于
   该切片；排除
   预先存在、范围外、其他参与者以及混合未完成任务改动的文件，默认不使用补丁暂存绕过混合边界；
3. 对该切片执行项目规定的聚焦审查和必要验证，Critical/Important 清零；共享契约、manifest、生成链或
   测试证据不能独立归属时，继续累积到边界完整，不为减少文件数强行提交；
4. 暂停会修改该切片文件或目标仓库 Git 状态的调度，把 `AUTHORIZED_COMMIT_SET` 交给“Git 与外部动作边界”
   的统一事务协议；使用 conventional commit 记录已完成结果，不使用 `WIP:` 表示已验收交付；
5. 统一事务成功后更新完整 Target baseline 并恢复 `ready_queue`；保留原始 Change base，确保 Stage 4 对累计
   提交和剩余改动做 whole-change 审查。事务失败时保持冻结并按统一错误状态恢复，不复制另一套 Git 规则。

阶段提交只减少安全工作树中的累计改动，不触发归档、不把整个 change 标记完成，也不替代 3.6 的验收或
完成事件；DAG 后继是否释放仍只由真实任务/场景组验收决定。没有合格文件集时继续实施或重划边界，不创建
空提交，不把未完成改动硬塞进本批次。

## Stage 6：Fork PR 交付与评审戴明环

只有用户明确要求推送分支、开 PR、盯着评审修到过或合入时才进入本阶段。没有这些授权时，Stage 5 的报告就是终点，
只给出建议动作。本地验证阶段可在已有实施授权内复用 6.4 的修复和复验，平台交付继续按本阶段的授权执行。本阶段不建立第二套 Git 或 PR 流程：分支创建、推送纪律、PR 修改前状态确认和 `pr-watch` 监控由
`independent-tools/branch-manager` 拥有，本阶段只规定进入条件、修复循环和终止判定。项目规则优先；QEDA 规定交付
动作必须由用户另行明确授权并命名目标分支，也不允许把当前工作分支合入目标分支当成验证或归档的一部分。

### 6.1 进入条件

- 新候选首次交付时，最终结论为 `VERIFIED`，且 closeout 已完成或明确不适用。已有 PR 的验证或评审未完成时，沿用已有授权进入修复循环，按项目规则补齐对应的复核与验证后再交付修复候选。
- `Delivery authority` 已记录具体动作与**目标分支**：推送分支、开 PR、评审修复循环、合入分别是独立授权，
  不能从提交权限、验证结论或归档结果推导；
- 会话内连续执行 `PR_REPAIR_LOOP` 缺少 `loop_budget` 或目标分支时不进入循环，报告 `BLOCKED`，核实目标和预算，不自行设定预算。
- 已授权的既有 PR 定时收敛从平台核实目标分支，按 [定时任务的 CCS 执行要求](../../../independent-tools/branch-manager/references/pr-records.md#定时任务的-ccs-执行要求)逐次执行。每次调度以本轮执行窗口和一次戴明环为边界，按实际进度回填待办。用户给出的总轮次或时限继续生效。
- 目标分支取自用户指令或项目证据，不猜测；fork 集成主线的证据（分支归属、PR 基线惯例）通常指向 fork 的
  `main`，`upstream` 只用于用户另行要求的批量出口，并把所选依据写进报告；
- 分支命名沿用项目惯例（如 `qin/<主题>`、`codex/<任务>`），并说明本 PR 的基线分支；
- PR base 必须是验证时命名的目标分支；base 不同或目标分支在归档后推进时，按项目规则使用托管平台的
  合入候选检查或 linked follow-up change，不把归档报告当作该交付对象的证据。

### 6.2 推送与开 PR

1. 推送与开 PR 前按 branch-manager 的“PR 修改前状态确认”确认远程 head、目标分支是否推进和 PR 当前状态；
   需要同步才能继续时，只有 Git 授权已覆盖该方向（目标分支或远程 PR 分支 → 当前分支）才执行同步与冲突处理，
   缺少这项许可时报告 `BLOCKED` 并请求授权；同步完成后重新确认，不沿用旧结论；
2. 同步目标分支或解决冲突后，推送前重算交付面：全量 grep 旧依赖 pin、脚本硬编码计数（包数/客户端工厂数等）、`pnpm install --frozen-lockfile` 冷装与 allowBuilds 覆盖，并重算 spec/feature/test 映射；旧 head 的 CI 与评审结论随 head 变化失效。
3. 只推送授权范围内的分支，不使用 `--force`；需要 `--force-with-lease` 的窄边界情形必须先取得用户明确授权，
   再按 branch-manager 与项目 Git 规则执行，本阶段不自行决定；
4. 创建分支、PR 或工作树前确认项目要求的名称、基线、目标、提交范围或落点；已有明确确认直接复用。明确 base 与 head 后开 PR；PR 描述由既有 change、任务状态、审查与验证结论拼成，不新造报告、
   不建立第二份验收结论；
5. fork 模式下 PR 在 fork 内闭环评审，跨仓出口由既有机制或用户决定；
6. 推送和开 PR 不改变归档状态，也不把当前工作分支合入目标分支。

### 6.3 监控

按 [branch-manager 的 PR 值守与收敛](../../../independent-tools/branch-manager/references/pr-records.md#pr-值守与收敛)指定实际仓库与 PR 号。监控信号包括当前 head/base、草稿、冲突、CI 回执、评论和正式评审。变化后读取对应平台证据。会话内可以轮询或复用已有任务，用户明确要求周期值守时才新建任务。每轮本地验证和推送前门禁沿用 [本地验证入口](pre-pr-local-verification.md)。
快照基线和轮次计数随会话与同一份报告记录，跨会话恢复时从 PR 上的评审结论重建轮次，本阶段不写第二套状态账本。

刷新 PR 验证清单时，先按 [branch-manager 的状态确认](../../../independent-tools/branch-manager/SKILL.md#pr-修改前状态确认)核对候选，再按[PR 验证记录](../../../independent-tools/branch-manager/references/pr-records.md#刷新-pr-验证清单)同步当前验证、历史验证和人工用例。流水线运行中以任务状态、当前步骤和日志为准。测试框架自测会打印预期失败，结合外层退出码、实际测试目标和失败汇总判断。

### 6.4 戴明环修复

开发作者按 Plan → Do → Check → Act 闭环，角色按 [code-review](../../../code-review/SKILL.md#开发作者与独立评审者)核对。输入包括本地验收失败或证据缺项、当前 PR 的评审与 CI、以及上轮仍可推进的待办。没有新评论时也从既有待办继续。独立评审者从固定候选发出有证据的发现，交由开发作者修复，再复核作者提交的候选。

1. **Plan**：按[通过条件清单](pre-pr-local-verification.md#先列齐-pass-条件再逐项收敛)定位未满足的条目。把新评论与 CI 失败逐条归类，确定是否属于当前 PR 及处置优先级。按项目严重度记录确认的问题，识别失败出在产品、测试、环境还是证据。绑定候选和实际入口，写明复现、失败判据、预期结果与传播范围。需要判断归属时，用同一场景、输入和条件对照目标基线与候选。基线已有且用户裁定后续处理的事项关联现有工单或在已授权时创建工单，记录责任方并保留实测状态。
2. **Do**：由开发作者在授权和已确认边界内做最小修复。遵守项目测试策略、场景组粒度和文件归属，按失败归因处理产品、测试、环境或证据。优先复用能暴露问题的失败用例，存在特定覆盖缺口时按项目策略补回归断言。测试本身错误时，按规格修正夹具或预期，保留对真实回归的检出能力。change 已经归档时，先按项目对归档后更正的规则建立或继续 linked follow-up change，再在其 Apply 边界内修复。
3. **Check**：复跑原失败场景，再重跑受影响的项目原生聚焦验证和真实入口。核对修复前后的可观察结果，重算失效证据，逐条对账当前候选的全部必验场景。有缺口则回到 Plan。项目有验证状态机制时，活动 change 完成实际复核和验证后重新 capture/check。已归档的修复候选在后续 change 完成复核与验证并保持原归档验收记录的历史版本。同步目标分支或推送新 head 后，核对新候选的必需 CI。
4. **Act**：把复验回执回填到原条目。有已验收的代码变更且授权覆盖时，以追加提交推送修复并回读新 head。按 [PR 验证记录](../../../independent-tools/branch-manager/references/pr-records.md#作者补验证据)集中发布或追加与实际受测候选对应的证据，回读 PR 正文或评论、附件、CI 与评审，再决定下一轮待办。当前轮可独立做的验证继续推进，外部条件待满足时按终止判定保留现场。

### 同题复发的根因升级

**同一个问题第 2 次出现时，必须升级为根因分析，不得重复上一轮同层次的定界、归因或登记动作。**「同一问题」按指纹判定：同一检查/用例/门槛再次失败、同一现象再次复现，或上一轮已给出定界结论的问题再次出现——即使本轮定界更完整、证据更充分，也只算同一层次动作的重复，不构成推进。

- **为什么**：定界成功不等于解决。反复「归因外部 + 如实登记」会让卡在自身交付门槛上的问题永久挂着（实战：同一 dsh-test 门槛连续四次红，前三轮都完成了完整定界并登记，直到第四轮才转入根因修复——前两轮就应触发本规则）。
- **升级动作**：带着上一轮定界结论回答一个问题——「为什么还不修」。可修则直接进入最小修复（先在本机或受控环境复现，再改实现或测试，用原失败用例回归）；确不可修则写明具体阻断面（授权边界、归属仓库、上游产品语义裁决）并给出推动记录（提交给归属方的材料或请求裁决的输入），阻断面不得由「尚未尝试」充当。
- **可执行的判据**：第 2 次起，任何「非本问题引入」「上游既有」「环境偶发」类结论必须同时附带两项之一——本授权内可执行的解决动作（已做或本轮做），或已发出的归属方推动材料。两者皆无时该轮按未完成处理，不得报告为收敛。
- **与终止判定的关系**：本规则先于 [6.5 终止判定](#65-终止判定)的「BLOCKED」行生效——BLOCKED 用于根因分析之后仍不可修的情形；未做根因分析就登记定界并继续等待，不属于 BLOCKED，属于本节的未完成轮次。

### 6.5 终止判定

| 情况 | 处理 |
|---|---|
| 最新评审通过且绑定当前 head，必需 CI 已通过，head/base 已核对且平台无冲突 | 结束当轮工程收敛。另行回读平台正式审批和分支保护，门禁全部满足时报告可合入，合入等待用户当场明确确认，且不得开启自动合并 |
| 达到 `loop_budget` 的轮次或时限 | 循环状态记 `INCOMPLETE`，保留 PR 与工作树现场，列出剩余问题 |
| 同一根因连续修复失败、需要扩边界或需要人类裁决 | 循环状态记 `BLOCKED`，停止叠加猜测性修复 |
| CI 失败来自基线或已知偶发问题 | 保留实际失败与日志，按 [CI 失败与重跑](../../../independent-tools/branch-manager/references/pr-records.md#ci-失败与重跑)在授权范围内处理 |
| 生命周期门禁（如 `openspec-required`）红 | 不是基线噪音：按项目 gate 规则收口结论、归档与基础映射；不得只改字样，也不得长期保留“诚实红”绕过合入 |
| `mergeable=false` 或目标分支已推进 | 按 branch-manager 的“PR 修改前状态确认”区分平台重算与实际冲突。确需同步时按现有 Git 授权处理，缺少许可时报 `BLOCKED`。候选变更按 6.4 重新复核与验证，禁止直接覆盖远程 |

循环状态取 `进行中 | COMPLETE | INCOMPLETE | BLOCKED`，只写入报告的 PR 字段；`结果` 字段始终描述 change 的
验证结论，不因循环状态改变。同一情形命中多行时按最需要人类介入的一行判定，`BLOCKED` 优先于 `INCOMPLETE`。
评审 ✅ 必须绑定当前 head：结论里给出的 head 或评审提交要与当前 head 一致，之后有新推送即失效，不能只看
“最新 commit 之后没有新评论”；CI 为 `pending` 或未注册时不得视为通过。没有注册 CI 时必须明确记录这一点，按项目配置核对所需车道与缺失原因。不执行：不改写已推送历史（Stage 6.2 明确授权的 `--force-with-lease` 除外）、不自行合入、不部署、不用 PR 描述或修订记录掩盖历史。
评审发布回读和合入门禁判断沿用 [branch-manager 的评审发布与合入状态](../../../independent-tools/branch-manager/references/pr-records.md#评审发布与合入状态)。

完成后把最终 PR 事实补进同一份 Stage 5 报告，不新开报告。

## Git 与外部动作边界

- 默认不 stage、不 commit、不 push、不创建 PR、不部署；
- `AUTHORIZED_COMMIT_SET` 始终表示“下一次 commit 的准确文件及内容集合”，每次提交前重新计算：增量模式
  从 3.7 已完整验收的切片得到，closeout 模式从最终已确认 diff 得到；两种模式都排除预先存在、范围外或
  其他参与者的改动；
- Commit mode 默认为 `CLOSEOUT_ONCE`；只有用户明确要求多个本地提交、分批提交或阶段性提交时才设置
  `INCREMENTAL_CHECKPOINT`，该授权仅在当前任务和目标仓库/分支有效；
- 紧邻暂存前重新读取 branch、HEAD 和 status，并与 Target baseline 比较；发生漂移时停止。当前分支是
  `main`/`master` 时默认停止提交；用户当场明确允许该目标分支与提交范围时按其授权执行。
  创建分支或工作树须先确认名称、基线及落点，不把本地提交授权当作创建许可；
- 暂存前拒绝进行中的 merge/rebase/cherry-pick/revert（`MERGE_HEAD`、rebase state、`CHERRY_PICK_HEAD`、
  `REVERT_HEAD`）；普通本地 commit 授权不包含完成这些 Git 操作的权限；
- 从暂存开始到 commit/tree 核验完成，目标仓库的 Git index 和当前分支必须由协调者独占；其他 Agent、hook
  或流程造成的 HEAD/index 漂移都必须停止本次提交；
- 只暂存 `AUTHORIZED_COMMIT_SET` 中的明确路径，不改动预先存在的 staged 状态；暂存后必须检查
  `git diff --cached --name-status` 和 `git diff --cached`，文件集合或内容不完全匹配就停止提交；
- 提交前执行项目规定的审查与验证，并证明结果对应精确暂存快照；剩余工作树改动参与过的测试结果不能单独
  证明 staged tree 有效；不得 `--force`（Stage 6.2 明确授权的 `--force-with-lease` 情形除外）；
- 记录 `pre_commit_head` 和 `reviewed_tree = git write-tree`，紧邻 commit 前复核二者及完整 cached diff；
  提交后读取完整 parent 列表，验证新提交恰好一个 parent 且该 parent 等于 `pre_commit_head`，同时验证
  `HEAD^{tree}` 等于 `reviewed_tree`；任一不一致时报告 `COMMIT_TREE_MISMATCH` 并停止，不自动 amend、reset
  或 push；
- 一个 task、worker 返回、TDD transition 或 artifact 完成不会自动成为 commit 边界；
- `INCREMENTAL_CHECKPOINT` 按 3.7 的 `AUTHORIZED_COMMIT_SET` 提交完整验收切片，门禁是切片验收通过、
  切片必要审查/验证通过、准确暂存集、工作分支和独立 Git 授权；它不要求整个 change 已归档；
- 用户只要求“一个本地 commit”或未明确要求分批时使用 `CLOSEOUT_ONCE`，只创建一个 closeout commit；
- closeout commit 的统一门禁是 `VERIFIED + archive SUCCESS/N/A + 独立 Git 授权`；官方归档存在时必须
  `archive=SUCCESS`，fallback 无归档操作时允许 `archive=N/A`。提交后报告 hash 和 status；
- `INCREMENTAL_CHECKPOINT` 表示“零到多个 checkpoint + 一个最终 closeout”：Stage 4 修复、Stage 5 归档或
  其他剩余授权内 diff 在上述 closeout 门禁通过后形成最终 closeout；若没有剩余 diff，不创建空 commit，
  只报告已有 checkpoint hashes；
- 每次增量提交后更新完整 Target baseline，但保留原始 Change base；最终审查和验证必须覆盖 Change base
  以来的全部 checkpoint commits 与剩余 diff；
- push、PR、评审修复循环、合入和部署各自需要明确授权，不能从 commit 权限推导，也不能从验证或归档结论推导；
  授权必须命中用户指定的目标分支；
- 交付动作按 Stage 6 执行：分支、推送纪律、PR 状态确认和 `pr-watch` 归 `independent-tools/branch-manager`，
  本文件不复制其 Git 规则，也不建立第二套 PR 或监控账本；
- 本 skill 不自行合入目标分支、不改写已推送历史、不部署；合入必须由用户当场明确确认，不能从此前推送或值守授权推导，不得开启自动合并。
