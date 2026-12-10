import { normalizeGiteaIssue, normalizePullRequests, normalizeSyncHealth } from '../lib/requirementSource.ts'
import { normalizeSdd, type SddSnapshot } from '../lib/sddSource.ts'
import { isExecutionKind, kindOf } from '../lib/requirementModel.ts'
import { parseWorkItemKey } from '../../../integrations/business-key.mjs'
import { bugVersion, fixedBugVersion } from '../../../integrations/bug-versions.mjs'
import { STANDARD_MONTH_DAYS, monthlyAllocation, monthEstimate, currentPlanningMonth } from '../../../integrations/monthly-planning.mjs'

export type Priority = 'P0' | 'P1' | 'P2' | 'P3'

/** DoR 评审结论：pending=待评审，passed=通过，waived=豁免（需备注） */
export type ReviewStatus = 'pending' | 'passed' | 'waived'

export interface Stage {
  id: string
  name: string
  /** hex color, e.g. #6366f1 */
  color: string
  /** 是否为"完成/归档"类阶段 */
  isDone: boolean
  /** 在制品上限，0 表示不限 */
  wipLimit: number
  /** 需求池阶段：固定存在、不属于管道，不参与管道列/风险/负载统计 */
  isPool?: boolean
}

export interface Member {
  id: string
  name: string
  role: string
  /** 对应的平台登录账号（PL 在设置里维护，可选）：成员名与登录账号一致时可不填。
   *  用于识别「自己名下」的任务——登录成员可自行修改负责人为自己的任务。 */
  accountId?: string
  /** hex color, 用于头像与负载条 */
  color: string
  /** 月度管道（人天/月）：该成员一个月的可投入工作量基准，负载率 = 在用工作量 / 月度管道 */
  monthlyCapacity: number
  /** 默认投入比例；旧 monthlyCapacity 只作迁移输入。 */
  defaultAllocation?: number
  /** YYYY-MM → 投入比例，后续月份沿用最近配置。 */
  monthlyAllocations?: Record<string, number>
  /** 隐藏（如被借调）：其任务与负载不在视图中展示，仅小组成员名单里可见 */
  hidden?: boolean
}

/** 功能特性：需求的产品能力维度，独立于成员、阶段、release 与标签。
 *  一条需求只归一个特性；特性进度由需求派生，不单独存储。 */
export interface Feature {
  id: string
  name: string
  /** hex color，用于功能看板与需求卡片 */
  color: string
  /** 特性负责人（成员 id），可为空 */
  ownerId: string | null
  /** 目标 release（YYYY-MM 或排期标签）；null = 未定 */
  targetIteration: string | null
  /** 归档后保留需求归属，但不再进入功能看板 */
  archived?: boolean
  note?: string
}

export interface GiteaIssueSnapshot {
  sourceKey: string
  instanceUrl: string
  repository: string
  repositoryId?: number
  issueId: number
  number: number
  url: string
  title: string
  body: string
  state: 'open' | 'closed'
  labels: string[]
  assignees: { login: string; name?: string }[]
  updatedAt?: string
  syncedAt: string
  acceptanceCriteria?: string
}

export interface GiteaPullRequest {
  repository: string
  number: number
  url: string
  state: 'open' | 'closed'
  merged: boolean
  headSha?: string
  mergeSha?: string
  updatedAt?: string
}

export interface SyncHealthRecord {
  kind: 'issues' | 'pulls' | 'requirements-out' | 'bugs-out'
  instanceUrl: string
  repository: string
  attemptedAt: string
  successAt?: string
  status: 'success' | 'error'
  counts: {
    created: number
    updated: number
    movedIn: number
    movedOut: number
    conflicts?: number
    pending?: number
    skipped?: number
  }
  error?: string
}

/** 平台需求类型：RR 原始需求、IR 初始需求、US 用户故事。BUG 由 Gitea 仓库 Issue 直接承载，不进平台。 */
export type RequirementKind = 'RR' | 'IR' | 'US'

/** RR 分析决策：接纳 / 退回 / 挂起。 */
export type RequirementDecision = 'accepted' | 'returned' | 'held'

/** 平台管理任务对应的 Gitea 执行单映射；与入站 gitea 快照分开保存。 */
export interface ExternalIssueRef {
  /** 已有 Issue 仅关联，平台同步不接管其正文。 */
  projectionMode?: 'reference'
  instanceUrl: string
  repository: string
  repositoryId?: number
  issueId: number
  number: number
  url: string
  marker: string
  status: 'pending' | 'synced' | 'conflict' | 'error'
  lastPushedAt?: string
  lastProjectedHash?: string
  remoteUpdatedAt?: string
  error?: string
}

/** Gitea 中未带平台标记、尚未受理的 Issue；由入站同步写入，需求类可人工转成 RR/IR/US。 */
export interface PendingIssue {
  sourceKey: string
  instanceUrl: string
  repository: string
  issueId: number
  number: number
  url: string
  title: string
  body?: string
  state: 'open' | 'closed'
  labels: string[]
  author?: string
  updatedAt?: string
  firstSeenAt: string
  status: 'pending' | 'ignored'
}

/** BUG 单在平台侧的生命周期；Gitea Issue 状态是只读执行事实，不直接映射为本地状态。 */
export type BugStatus = 'analysis' | 'fixing' | 'testing' | 'acceptance' | 'closed'

export const BUG_STATUSES: BugStatus[] = ['analysis', 'fixing', 'testing', 'acceptance', 'closed']

export const BUG_STATUS_META: Record<BugStatus, { label: string; className: string; dot: string }> = {
  analysis: { label: '待分析', className: 'border-amber-200 bg-amber-50 text-amber-700', dot: '#f59e0b' },
  fixing: { label: '修复中', className: 'border-blue-200 bg-blue-50 text-blue-700', dot: '#3b82f6' },
  testing: { label: '测试中', className: 'border-violet-200 bg-violet-50 text-violet-700', dot: '#8b5cf6' },
  acceptance: { label: '待验收', className: 'border-indigo-200 bg-indigo-50 text-indigo-700', dot: '#6366f1' },
  closed: { label: '已关闭', className: 'border-slate-200 bg-slate-50 text-slate-500', dot: '#94a3b8' },
}

/**
 * 平台跟踪的 BUG 单：来源事实（Issue/标签/状态）由同步维护，本地维护状态、严重度、负责人。
 * BUG Issue 已在 Gitea 创建，平台不重复出站；Gitea Issue 关闭不等于本地验收关闭。
 */
export interface BugTicket {
  workload?: number
  monthlyEstimates?: Record<string, number>
  /** 具体发现版本和修复版本；不等于月度迭代或正式发布证明。 */
  foundInVersion?: string | null
  fixedInVersion?: string | null
  releasedAt?: string | null
  releaseVersion?: string | null
  releaseRegistrationId?: string | null
  executionHistory?: Record<string, unknown>[]
  deliveryStatus?: string
  linkageVersion?: string
  executionMode?: 'native' | 'standard'
  executionCycle?: number
  workflowManaged?: boolean
  requesterId?: string
  reporterLogin?: string
  workflowCancelled?: boolean
  /** QEDASDD 来源关联与交付事实，不替代业务验收。 */
  sdd?: SddSnapshot
  repositoryId?: number
  id: string
  sourceKey: string
  instanceUrl: string
  repository: string
  issueId: number
  number: number
  url: string
  title: string
  sourceState: 'open' | 'closed'
  labels: string[]
  severity: Priority
  status: BugStatus
  assigneeId?: string | null
  note?: string
  /** 新平台 BUG 编号如 BUG2026120001；旧号保持原样。 */
  bugKey?: string
  /** 平台 BUG 与 Gitea Issue 的出站映射 */
  externalIssue?: ExternalIssueRef
  /** gitea=来源同步；platform=平台登记 */
  origin?: 'gitea' | 'platform'
  /** 迁移/同步保留的执行事实（只读）：PR、提交、目标迭代、原任务 id */
  pullRequests?: GiteaPullRequest[]
  prNumbers?: number[]
  commitShas?: string[]
  iteration?: string | null
  sourceTaskId?: string
  firstSeenAt: string
  updatedAt?: string
  syncedAt: string
}

export interface Task {
  fastUsAdmission?: { actor: string; revoked?: boolean; material?: Record<string, unknown>; [key: string]: unknown }
  deliveryStatus?: string
  linkageVersion?: string
  executionMode?: 'native' | 'standard'
  executionCycle?: number
  workflowManaged?: boolean
  workflowPhase?: string
  workflowProfile?: 'standard' | 'simple'
  workflowScope?: { singlePoint: boolean; architectureChange: boolean; crossService: boolean; migration: boolean; publicApiChange: boolean }
  workflowCancelled?: boolean
  /** QEDASDD 来源关联与交付事实，不替代业务验收。 */
  sdd?: SddSnapshot
  id: string
  title: string
  stageId: string
  /** 负责人，可为空（待分配） */
  assigneeId: string | null
  priority: Priority
  tags: string[]
  /** YYYY-MM-DD，可为空 */
  dueDate: string | null
  /** 0-100 */
  progress: number
  /** 预估工作量（人天），用于成员负载率核算；需求池里 0 表示尚未评估 */
  workload: number
  monthlyEstimates?: Record<string, number>
  /** 需求设计说明/链接；需求池里填写后才允许落管道 */
  design?: string
  /** 验收标准：与 Gitea Issue 模板保持一致，沙盘只做投影 */
  acceptanceCriteria?: string
  /** 评审结论：pending=待评审，passed=通过，waived=豁免（需备注） */
  reviewStatus?: ReviewStatus
  /** 评审备注 / 豁免原因 */
  reviewNote?: string
  reviewedBy?: string
  reviewedAt?: string
  note: string
  createdAt: string
  /** 手动排序序号（同一格子/列内），未设置时按创建时间排序 */
  order?: number
  /** 挂载的月度 release（YYYY-MM；历史数据可能是 1230-iter1 等旧标签）；null = 未挂（待排） */
  iteration?: string | null
  /** 所属功能特性；null = 未归特性 */
  featureId?: string | null
  /** 已发布时间（YYYY-MM-DD）；有值才算「已交付」，与「已完成」区分开 */
  releasedAt?: string | null
  /** 发布版本/标签（如 2026-11） */
  releaseVersion?: string | null
  /** 显式入包清单的登记回执；历史交付没有此字段 */
  releaseRegistrationId?: string | null
  /** 阻塞原因；有值视为阻塞，用于 aging / 负载视图 */
  blockedReason?: string
  /** 进入当前阶段的 ISO 时间；用于 aging WIP，缺失时回退 createdAt */
  stageEnteredAt?: string
  /** 关联的 Gitea PR 编号（用于 CI → 任务追溯） */
  prNumbers?: number[]
  /** 关联的 commit SHA（可来自 PR / CI run） */
  commitShas?: string[]
  /** 需求类型；缺失按 US 处理（历史数据兼容）。 */
  kind?: RequirementKind
  /** 上级需求：US→IR、IR→RR。 */
  parentId?: string | null
  /** 新需求编号为类型＋YYYYMM＋至少4位流水号；兼容旧带横线编号。 */
  requirementKey?: string
  /** 需求生命周期状态；US 可从管道阶段派生，RR/IR 由平台维护。 */
  requirementStatus?: string
  /** Gitea 历史来源任务：保留源标题只读；平台管理的任务为 false/undefined。 */
  legacySource?: boolean
  /** RR 来源渠道（客户/现场/市场/内部等）。 */
  sourceChannel?: string
  /** RR 提出人（成员 id；与计划负责人分开，避免污染成员负载）。 */
  requesterId?: string | null
  /** RR 承接人。 */
  recipientId?: string | null
  /** RR 期望完成时间（YYYY-MM-DD）。 */
  expectedAt?: string | null
  /** RR 分析决策。 */
  decision?: RequirementDecision
  /** RR 决策原因 / 退回原因 / 挂起原因。 */
  decisionNote?: string
  decidedBy?: string
  decidedAt?: string
  /** IR 承诺时间。 */
  committedAt?: string
  committedBy?: string
  /** US 三要素（INVEST / 角色-活动-价值）。 */
  storyRole?: string
  storyActivity?: string
  storyValue?: string
  /** 平台管理的 US 对应的 Gitea 执行单；出站同步维护。 */
  externalIssue?: ExternalIssueRef
  /** Gitea 来源事实，只读投影；本地计划字段不由同步覆盖。 */
  gitea?: GiteaIssueSnapshot
  pullRequests?: GiteaPullRequest[]
}

/** 迭代基线：W1 冻结的需求范围快照，不可变。 */
export interface IterationBaselineItem {
  taskId: string
  title: string
  workload: number
  assigneeId: string | null
  featureId: string | null
  priority: Priority
  stageId: string
}

export interface IterationBaseline {
  teamId?: number
  iteration: string
  frozenAt: string
  frozenBy: string
  items: IterationBaselineItem[]
  note?: string
}

/** 交付事件：手工/CI/发布回传的统一事件流，用于 lead time、自动流转与审计。 */
export type DeliveryEventType =
  | 'committed'
  | 'started'
  | 'stage_changed'
  | 'completed'
  | 'released'
  | 'reopened'
  | 'descoped'
  | 'carried_over'
  | 'blocked'
  | 'unblocked'

export interface DeliveryEvent {
  id?: number | string
  taskId: string
  iteration: string | null
  eventType: DeliveryEventType
  fromStageId?: string | null
  toStageId?: string | null
  workload?: number
  actor?: string
  source: 'manual' | 'gitea' | 'ci' | 'release' | 'local'
  externalId?: string
  occurredAt: string
  payload?: Record<string, unknown>
}

/** 门禁人工结果：自动推导之外，允许 owner 显式确认或豁免，并记录原因。 */
export type ReleaseGateManualStatus = 'confirmed' | 'waived'
export type ReleaseGateDecision = 'transfer' | 'continue' | 'kill'

export interface ReleaseGateRecord {
  teamId?: number
  iteration: string
  gateId: string
  status: ReleaseGateManualStatus
  decision?: ReleaseGateDecision | null
  note?: string
  actor?: string
  decidedAt: string
}

/** Gitea Actions 的 workflow run，由同步脚本回传；用于 CI 健康度与 DORA。 */
export interface CiRun {
  id?: number
  repo: string
  prNumber?: number | null
  runId: string
  workflow: string
  branch: string | null
  commitSha: string | null
  event: string | null
  status: string
  conclusion: string | null
  startedAt: string | null
  finishedAt: string | null
  commitAt: string | null
  htmlUrl: string | null
  taskId?: string | null
  iteration?: string | null
}

/** 发包记录：Gitea release 或成功打包 workflow；客户端产品没有生产部署。 */
export interface Deployment {
  id?: number
  repo: string
  environment: string
  version: string | null
  commitSha: string | null
  status: string
  startedAt: string | null
  finishedAt: string | null
  commitAt: string | null
  isRollback: boolean
  htmlUrl: string | null
  source: string
  externalId: string
  taskId?: string | null
  iteration?: string | null
}

/** 历史未归属 release 的完成项统一标签：不塞进任何月度迭代，单独统计。 */
export const HISTORICAL_ITERATION = '历史未归属'

/* ------------------------------ 发包记录 ------------------------------ */

export type PackageSmokeStatus = 'pending' | 'passed' | 'failed' | 'waived'

export interface PackageSmokeItem {
  /** install / start / core / version / checksum / signature */
  id: string
  label: string
  status: PackageSmokeStatus
  note?: string
  checkedBy?: string
  checkedAt?: string
  /** 记录结论时的候选身份指纹；候选变更后该结论失效 */
  candidateFingerprint?: string
}

/** 门禁只认这个候选身份；任一字段变化都会让旧 smoke/门禁结论失效。 */
export interface PackageCandidate {
  branch: string
  commitSha: string
  tag: string
  ciRunId: string
  artifactSha256: string
  recordedAt: string
  recordedBy?: string
}

export interface PackageArtifacts {
  installerName?: string
  installerUrl?: string
  portableName?: string
  portableUrl?: string
  checksum?: string
  signature?: string
  releaseNotesUrl?: string
  knownIssues?: string
}

export type PackageGateStatus = 'confirmed' | 'waived'

/** 包级人工门禁结论；团队级门禁仍存 release_gates */
export interface PackageGateDecision {
  gateId: string
  status: PackageGateStatus
  note?: string
  actor?: string
  decidedAt: string
  /** 确认时的候选身份指纹；候选变更后需要重新确认 */
  candidateFingerprint?: string
}

/** 一个发包批次对应一个共享客户端包（团队 6/8 共用） */
export interface PackageRelease {
  /** 发包批次 YYYY-MM */
  iteration: string
  /** 正式包版本 YYYY.MM.<patch> */
  version: string
  /** release/YYYY-MM */
  branch: string
  /** 参与本包的团队 id */
  teamIds: number[]
  /** 发布负责人（CIE） */
  releaseOwner: string
  /** 备份人 */
  backupOwner: string
  smoke: PackageSmokeItem[]
  artifacts: PackageArtifacts
  gateDecisions: PackageGateDecision[]
  /** 本包验证/发布的候选身份（分支、commit、tag、CI run、制品摘要） */
  candidate?: PackageCandidate
  problemVersion: boolean
  problemReason?: string
  problemAt?: string
  problemBy?: string
  registeredAt?: string
  registeredBy?: string
  notes?: string
}

export interface Iteration {
  /** 月度 release 名，YYYY-MM */
  name: string
  /** 开始日期 YYYY-MM-DD */
  startDate: string
  /** 交付（出稳定 release）日期 YYYY-MM-DD，即当月最后一个工作日 */
  endDate: string
}

export interface ReleaseRegistrationEvidence {
  release: { url: string; tag: string }
  assets: { name: string; url: string; sha256?: string }[]
  associations: {
    teamId: number
    taskId: string
    pr?: { url: string; number?: number }
    commits: string[]
    reviewed: true
  }[]
}

/** CIE 显式核对的入包清单，按团队原子登记；manifestId 关联跨团队回执。 */
export interface ReleaseRegistration {
  manifestId: string
  teamId: number
  taskIds: string[]
  iteration: string
  releaseVersion: string
  releasedAt: string
  evidence: ReleaseRegistrationEvidence
}

export interface SandboxData {
  /** 类型与月份的已用流水上限；删除工作项不回退。 */
  businessKeyCounters?: Record<string, number>
  members: Member[]
  stages: Stage[]
  tasks: Task[]
  /** 功能特性清单（受控字典，由 PL 在设置里维护） */
  features: Feature[]
  /** 当前月度 release（YYYY-MM）。缺失时按当月生成 */
  iteration: Iteration
  /** 月度排期（release 甘特 + 里程碑）。与任务管道独立，通过迭代周期联动「本周在做什么」。缺失时为空 */
  schedule: ScheduleData
  /** 发包记录；由包团队（默认团队 6）维护，两个团队共用一个包 */
  packages?: PackageRelease[]
  releaseRegistrations?: ReleaseRegistration[]
  /** 来源同步健康信息；无法连接平台时以最后成功时间判断数据是否过期。 */
  syncHealth?: SyncHealthRecord[]
  /** Gitea 中未带平台标记、待受理的 Issue；不直接生成任务。 */
  pendingIssues?: PendingIssue[]
  /** 平台跟踪的 BUG 单；由入站同步按标签/标题自动建单，本地维护状态与负责人。 */
  bugs?: BugTicket[]
  /** 需求模型数据版本；用于后续兼容迁移。 */
  requirementSchemaVersion?: number
}

/** 沙盘数据的所有写操作；reducer 与操作日志共用同一套 action 定义 */
export type SandboxAction =
  | { type: 'task.add'; task: Omit<Task, 'id' | 'createdAt'> }
  | { type: 'task.update'; task: Task }
  | { type: 'task.delete'; taskId: string }
  | { type: 'pendingIssue.ignore'; sourceKey: string }
  | { type: 'bug.add'; bug: BugTicket }
  | { type: 'bug.update'; bug: BugTicket }
  | { type: 'bug.delete'; bugId: string }
  | { type: 'task.move'; taskId: string; stageId: string; assigneeId?: string | null; beforeId?: string }
  | { type: 'stage.add'; name: string }
  | { type: 'stage.update'; stage: Stage }
  | { type: 'stage.remove'; stageId: string }
  | { type: 'stage.reorder'; stageId: string; dir: -1 | 1 }
  | { type: 'member.add'; name: string; role: string }
  | { type: 'member.update'; member: Member }
  | { type: 'member.remove'; memberId: string }
  | { type: 'feature.add'; name: string }
  | { type: 'feature.update'; feature: Feature }
  | { type: 'feature.remove'; featureId: string }
  | { type: 'iteration.update'; iteration: Iteration }
  /** 把一个 release 内所有已完成且未记录发布的任务标记为已交付 */
  | { type: 'delivery.release'; iteration: string; releasedAt: string; releaseVersion: string | null }
  | { type: 'package.update'; release: PackageRelease }
  | { type: 'schedule.set'; schedule: ScheduleData }
  | { type: 'data.reset' }
  | { type: 'data.import'; data: SandboxData }

export interface Filters {
  keyword: string
  memberId: string | 'all' | 'none'
  priority: Priority | 'all'
}

export const PRIORITY_META: Record<Priority, { label: string; className: string; dot: string }> = {
  P0: { label: 'P0 紧急', className: 'bg-white text-slate-700 border-slate-200', dot: '#b91c1c' },
  P1: { label: 'P1 高', className: 'bg-white text-slate-700 border-slate-200', dot: '#b45309' },
  P2: { label: 'P2 中', className: 'bg-white text-slate-600 border-slate-200', dot: '#64748b' },
  P3: { label: 'P3 低', className: 'bg-white text-slate-500 border-slate-200', dot: '#94a3b8' },
}

export const PRIORITIES: Priority[] = ['P0', 'P1', 'P2', 'P3']

/* ------------------------- 操作日志 ------------------------- */

export type OperationAction =
  | 'task.add' | 'task.update' | 'task.delete' | 'task.move'
  | 'pendingIssue.ignore'
  | 'bug.add' | 'bug.update' | 'bug.delete'
  | 'stage.add' | 'stage.update' | 'stage.remove' | 'stage.reorder'
  | 'member.add' | 'member.update' | 'member.remove'
  | 'feature.add' | 'feature.update' | 'feature.remove'
  | 'iteration.update' | 'delivery.release' | 'schedule.update'
  | 'data.import' | 'data.reset'
  | 'team.create' | 'team.editors'

export type OperationCategory = 'task' | 'config' | 'schedule' | 'release' | 'data' | 'team'

/** 提交给服务端的日志内容：id 由客户端生成，用于追加重试幂等 */
export interface OperationLogInput {
  id: string
  action: OperationAction | string
  targetType: string
  targetId?: string | null
  targetName?: string | null
  summary: string
}

export interface OperationLogEntry {
  /** 本地=uid 字符串；远程=数据库自增 id */
  id: string | number
  actor: string
  action: OperationAction | string
  targetType: string
  targetId?: string | null
  targetName?: string | null
  summary: string
  createdAt: string
}

/** 每个团队/本机最多保留的日志条数 */
export const OPERATION_LOG_LIMIT = 2000

export const OPERATION_ACTION_META: Record<
  string,
  { label: string; category: OperationCategory; className: string }
> = {
  'task.add': { label: '新建任务', category: 'task', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'task.update': { label: '编辑任务', category: 'task', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'task.delete': { label: '删除任务', category: 'task', className: 'bg-red-50 text-red-700 border-red-200' },
  'task.move': { label: '流转任务', category: 'task', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'pendingIssue.ignore': { label: '忽略待受理', category: 'task', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'bug.add': { label: '登记 BUG', category: 'task', className: 'bg-rose-50 text-rose-700 border-rose-200' },
  'bug.update': { label: '更新 BUG', category: 'task', className: 'bg-rose-50 text-rose-700 border-rose-200' },
  'bug.delete': { label: '删除 BUG', category: 'task', className: 'bg-red-50 text-red-700 border-red-200' },
  'stage.add': { label: '新增阶段', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'stage.update': { label: '编辑阶段', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'stage.remove': { label: '删除阶段', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'stage.reorder': { label: '调整阶段', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'member.add': { label: '新增成员', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'member.update': { label: '编辑成员', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'member.remove': { label: '删除成员', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'feature.add': { label: '新增特性', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'feature.update': { label: '编辑特性', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'feature.remove': { label: '删除特性', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'iteration.update': { label: '调整目标迭代', category: 'config', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'delivery.release': { label: '发包登记', category: 'release', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'package.update': { label: '更新包记录', category: 'release', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'package.problem': { label: '标记问题版本', category: 'release', className: 'bg-red-50 text-red-700 border-red-200' },
  'gate.confirm': { label: '门禁确认', category: 'release', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'gate.waive': { label: '门禁豁免', category: 'release', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'schedule.update': { label: '更新排期', category: 'schedule', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'data.import': { label: '导入数据', category: 'data', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'data.reset': { label: '恢复示例', category: 'data', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'team.create': { label: '创建团队', category: 'team', className: 'bg-slate-50 text-slate-600 border-slate-200' },
  'team.editors': { label: '代理 PL', category: 'team', className: 'bg-slate-50 text-slate-600 border-slate-200' },
}

export const OPERATION_CATEGORIES: { value: OperationCategory; label: string }[] = [
  { value: 'task', label: '任务' },
  { value: 'config', label: '团队配置' },
  { value: 'schedule', label: '双轨排期' },
  { value: 'release', label: '发包' },
  { value: 'data', label: '数据' },
  { value: 'team', label: '团队' },
]

/** 迭代风险等级：none=正常，warn=预警，risk=风险 */
export type RiskLevel = 'none' | 'warn' | 'risk'

export const RISK_META: Record<Exclude<RiskLevel, 'none'>, { label: string; className: string; dot: string; text: string }> = {
  warn: { label: '预警', className: 'bg-amber-50 text-amber-700 border-amber-200', dot: '#b45309', text: 'text-amber-700' },
  risk: { label: '风险', className: 'bg-red-50 text-red-700 border-red-200', dot: '#b91c1c', text: 'text-red-700' },
}

export interface RiskInfo {
  level: RiskLevel
  /** 迭代时间进度 0-100 */
  timeProgress: number
  /** 任务按自身在迭代内的可用时间应达到的进度 0-100 */
  expected: number
  /** 距交付日期剩余天数，已过期为负 */
  daysLeft: number
  /** 进度缺口 = 应达进度 - 实际进度 */
  gap: number
}

export const STAGE_COLORS = [
  '#475569', '#64748b', '#94a3b8', '#334155', '#0f766e',
  '#b45309', '#b91c1c', '#475569', '#64748b', '#94a3b8',
]

/** 生产风格色板：灰蓝为主，绿色只表示完成，琥珀提醒，红色风险。 */
export const TONE = {
  neutral: '#64748b',
  muted: '#94a3b8',
  done: '#059669',
  warn: '#b45309',
  danger: '#b91c1c',
  milestone: '#1e293b',
} as const

/** 阶段在界面中的统一色：完成态绿色，其余灰蓝，避免每个阶段一种颜色。 */
export function stageToneColor(stage?: Stage): string {
  return stage?.isDone ? TONE.done : TONE.neutral
}

export const FEATURE_TONE = TONE.muted
export const MEMBER_TONE = TONE.neutral

/** 可挂载的 release 选项：label 如 2026-10；month 为出包月份提示（如 10月） */
export interface IterationOption {
  label: string
  month?: string
}

/** 任务可挂载的月度 release 选项：当前 release + 排期里的月度 release 分组（及历史 iter 包）+ 已用标签 */
export function iterationOptions(data: SandboxData): IterationOption[] {
  const out: IterationOption[] = []
  const seen = new Set<string>()
  const push = (label: string, month?: string) => {
    if (!seen.has(label)) {
      seen.add(label)
      out.push(month ? { label, month } : { label })
    }
  }
  if (data.iteration?.name) push(data.iteration.name)
  // 月度 release 分组（release YYYY-MM）直接成为选项
  for (const g of data.schedule.groups) {
    const mm = /^release\s*(\d{4}-\d{2})$/i.exec(g.name.trim())
    if (mm) push(mm[1], `${Number(mm[1].slice(5, 7))}月`)
  }
  const groupNameById = new Map(data.schedule.groups.map((g) => [g.id, g.name]))
  // 兼容历史排期：iter 包条目（1230-iter1 式标签）
  for (const e of data.schedule.entries) {
    const gname = groupNameById.get(e.groupId) ?? ''
    if (!/release/i.test(gname)) continue
    const label = e.label.trim()
    if (!/^iter/i.test(label)) continue
    const prefix = gname.replace(/^release\s*/i, '').trim()
    if (!prefix) continue
    // 月份取 iter 包出包日期所在月（条目为 打tag~发包 区间，取结束月即出包月）
    push(`${prefix}-${label}`, `${Number(e.end.slice(5, 7))}月`)
  }
  for (const t of data.tasks) {
    // RR/IR 的 iteration 是目标版本/追溯信息，不进入执行迭代下拉。
    if (t.iteration && isExecutionKind(kindOf(t))) push(t.iteration)
  }
  return out.sort((a, b) => a.label.localeCompare(b.label))
}

export const MEMBER_COLORS = [
  '#64748b', '#475569', '#94a3b8', '#334155', '#0f766e',
  '#b45309', '#64748b', '#475569', '#94a3b8', '#334155',
]

export const FEATURE_COLORS = [
  '#64748b', '#475569', '#94a3b8', '#334155', '#0f766e',
  '#b45309', '#64748b', '#475569', '#94a3b8', '#334155',
]

/** 规范化特性清单：去重、补默认色、清理空值。 */
export function normalizeFeatures(raw: Feature[] | undefined | null): Feature[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: Feature[] = []
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue
    const id = String(f.id ?? '').trim()
    const name = String(f.name ?? '').trim()
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name,
      color: /^#[0-9a-f]{6}$/i.test(String(f.color ?? ''))
        ? String(f.color)
        : FEATURE_COLORS[out.length % FEATURE_COLORS.length],
      ownerId: typeof f.ownerId === 'string' && f.ownerId.trim() ? f.ownerId : null,
      targetIteration:
        typeof f.targetIteration === 'string' && f.targetIteration.trim() ? f.targetIteration.trim() : null,
      archived: f.archived === true,
      note: typeof f.note === 'string' && f.note.trim() ? f.note : undefined,
    })
  }
  return out
}

/** 成员月度管道默认值（人天） */
export const DEFAULT_MONTHLY_CAPACITY = 22.5
/** 工作项默认工作量（人天） */
export const DEFAULT_TASK_WORKLOAD = 1
/** 需求池阶段的固定名称 */
export const POOL_STAGE_NAME = '原始需求'

function findAvailableStageId(stages: Stage[], base: string): string {
  if (!stages.some((s) => s.id === base)) return base
  let n = 2
  while (stages.some((s) => s.id === `${base}-${n}`)) n += 1
  return `${base}-${n}`
}

/**
 * 规范化阶段：全团队恰好一个需求池阶段，固定第一、非完成态、WIP 不限。
 * 兼容历史数据：`isPool` → 名称「需求池」→ 名称「待规划」依次识别；
 * 同时存在多个池阶段时保留一个，其余阶段的任务通过 remap 合并过去。
 */
function normalizeStages(raw: Stage[] | undefined | null): {
  stages: Stage[]
  poolId: string | null
  remap: Map<string, string>
} {
  const stages: Stage[] = (Array.isArray(raw) ? raw : [])
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      ...s,
      id: String(s.id ?? '').trim(),
      name: String(s.name ?? '').trim() || '未命名阶段',
      color: /^#[0-9a-f]{6}$/i.test(String(s.color ?? '')) ? String(s.color) : '#6366f1',
      isDone: s.isDone === true,
      wipLimit: Number.isFinite(s.wipLimit) && s.wipLimit > 0 ? s.wipLimit : 0,
      isPool: s.isPool === true,
    }))
    .filter((s) => s.id)

  const existing =
    stages.find((s) => s.isPool) ??
    stages.find((s) => s.name === POOL_STAGE_NAME) ??
    stages.find((s) => s.name === '需求池') ??
    stages.find((s) => s.name === '待规划')

  let pool: Stage
  if (existing) {
    pool = { ...existing, name: POOL_STAGE_NAME, isDone: false, wipLimit: 0, isPool: true }
    stages[stages.findIndex((s) => s.id === existing.id)] = pool
  } else {
    pool = {
      id: findAvailableStageId(stages, 'st-pool'),
      name: POOL_STAGE_NAME,
      color: '#6366f1',
      isDone: false,
      wipLimit: 0,
      isPool: true,
    }
    stages.unshift(pool)
  }

  const remap = new Map<string, string>()
  for (const stage of stages) {
    if (stage.id === pool.id) continue
    if (stage.isPool || stage.name === POOL_STAGE_NAME || stage.name === '需求池' || stage.name === '待规划') {
      remap.set(stage.id, pool.id)
    }
  }
  const kept = stages.filter((s) => s.id === pool.id || !remap.has(s.id))
  return {
    stages: [pool, ...kept.filter((s) => s.id !== pool.id)],
    poolId: pool.id,
    remap,
  }
}

/** 单个成员的负载：在用（未完成）任务工作量合计 ÷ 月度管道 */
export function memberLoad(
  member: Member,
  tasks: Task[],
  month = currentPlanningMonth(),
): { used: number; capacity: number; pct: number } {
  const capacity = STANDARD_MONTH_DAYS * monthlyAllocation(member, month)
  // RR/IR 不进执行负载；只有 US 占用开发产能。
  const used = tasks
    .filter((t) => isExecutionKind(kindOf(t)))
    .reduce((sum, t) => sum + monthEstimate(t, month), 0)
  return { used, capacity, pct: capacity > 0 ? (used / capacity) * 100 : used > 0 ? Infinity : 0 }
}

/** 候选身份必须完整才保留；残缺数据视为“未记录”，避免半截证据被当成有效绑定。 */
function normalizePackageCandidate(raw: unknown): PackageCandidate | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const c = raw as Partial<PackageCandidate>
  const branch = typeof c.branch === 'string' ? c.branch.trim() : ''
  const tag = typeof c.tag === 'string' ? c.tag.trim() : ''
  const ciRunId = typeof c.ciRunId === 'string' ? c.ciRunId.trim() : ''
  const commitSha = typeof c.commitSha === 'string' ? c.commitSha.trim().toLowerCase() : ''
  const artifactSha256 = typeof c.artifactSha256 === 'string' ? c.artifactSha256.trim().toLowerCase() : ''
  if (!branch || !tag || !ciRunId) return undefined
  if (!/^[0-9a-f]{7,64}$/.test(commitSha) || !/^[0-9a-f]{64}$/.test(artifactSha256)) return undefined
  const recordedAt = typeof c.recordedAt === 'string' ? c.recordedAt.trim() : ''
  if (!recordedAt) return undefined
  return {
    branch,
    tag,
    ciRunId,
    commitSha,
    artifactSha256,
    recordedAt,
    recordedBy: typeof c.recordedBy === 'string' && c.recordedBy.trim() ? c.recordedBy.trim() : undefined,
  }
}

/** 规范化发包记录：丢弃无法归属月份的脏数据，补齐默认版本/分支/负责人。 */
function normalizePackages(raw: unknown): PackageRelease[] {
  if (!Array.isArray(raw)) return []
  const out: PackageRelease[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const p = item as Partial<PackageRelease>
    const iteration = typeof p.iteration === 'string' ? p.iteration.trim() : ''
    if (!/^\d{4}-\d{2}$/.test(iteration)) continue

    const smoke: PackageSmokeItem[] = []
    if (Array.isArray(p.smoke)) {
      for (const s of p.smoke) {
        if (!s || typeof s !== 'object' || typeof s.id !== 'string') continue
        smoke.push({
          id: s.id,
          label: typeof s.label === 'string' && s.label.trim() ? s.label : s.id,
          status: s.status === 'passed' || s.status === 'failed' || s.status === 'waived' ? s.status : 'pending',
          note: typeof s.note === 'string' ? s.note : undefined,
          checkedBy: typeof s.checkedBy === 'string' ? s.checkedBy : undefined,
          checkedAt: typeof s.checkedAt === 'string' ? s.checkedAt : undefined,
          candidateFingerprint:
            typeof s.candidateFingerprint === 'string' && s.candidateFingerprint.trim()
              ? s.candidateFingerprint.trim()
              : undefined,
        })
      }
    }

    const gateDecisions: PackageGateDecision[] = []
    if (Array.isArray(p.gateDecisions)) {
      for (const d of p.gateDecisions) {
        if (!d || typeof d !== 'object' || typeof d.gateId !== 'string') continue
        if (d.status !== 'confirmed' && d.status !== 'waived') continue
        gateDecisions.push({
          gateId: d.gateId,
          status: d.status,
          note: typeof d.note === 'string' ? d.note : undefined,
          actor: typeof d.actor === 'string' ? d.actor : undefined,
          decidedAt: typeof d.decidedAt === 'string' ? d.decidedAt : new Date().toISOString(),
          candidateFingerprint:
            typeof d.candidateFingerprint === 'string' && d.candidateFingerprint.trim()
              ? d.candidateFingerprint.trim()
              : undefined,
        })
      }
    }

    out.push({
      iteration,
      version:
        typeof p.version === 'string' && p.version.trim()
          ? p.version.trim()
          : `${iteration.replace('-', '.')}.0`,
      branch:
        typeof p.branch === 'string' && p.branch.trim()
          ? p.branch.trim()
          : `release/${iteration}`,
      teamIds: Array.isArray(p.teamIds)
        ? [...new Set(p.teamIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
        : [],
      releaseOwner:
        typeof p.releaseOwner === 'string' && p.releaseOwner.trim() ? p.releaseOwner.trim() : 'CIE',
      backupOwner:
        typeof p.backupOwner === 'string' && p.backupOwner.trim() ? p.backupOwner.trim() : 'dingdejun',
      smoke,
      artifacts: p.artifacts && typeof p.artifacts === 'object' ? p.artifacts : {},
      gateDecisions,
      candidate: normalizePackageCandidate(p.candidate),
      problemVersion: p.problemVersion === true,
      problemReason: typeof p.problemReason === 'string' ? p.problemReason : undefined,
      problemAt: typeof p.problemAt === 'string' ? p.problemAt : undefined,
      problemBy: typeof p.problemBy === 'string' ? p.problemBy : undefined,
      registeredAt: typeof p.registeredAt === 'string' ? p.registeredAt : undefined,
      registeredBy: typeof p.registeredBy === 'string' ? p.registeredBy : undefined,
      notes: typeof p.notes === 'string' ? p.notes : undefined,
    })
  }
  return out.sort((a, b) => b.iteration.localeCompare(a.iteration))
}

function normalizeReleaseRegistrations(raw: unknown): ReleaseRegistration[] {
  if (!Array.isArray(raw)) return []
  const out: ReleaseRegistration[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Partial<ReleaseRegistration>
    const manifestId = typeof row.manifestId === 'string' ? row.manifestId.trim().toLowerCase() : ''
    const iteration = typeof row.iteration === 'string' ? row.iteration.trim() : ''
    const releaseVersion = typeof row.releaseVersion === 'string' ? row.releaseVersion.trim() : ''
    const releasedAt = typeof row.releasedAt === 'string' ? row.releasedAt.trim() : ''
    const teamId = Number(row.teamId)
    const evidence = row.evidence
    if (!/^[0-9a-f]{64}$/.test(manifestId) || !/^\d{4}-\d{2}$/.test(iteration)) continue
    if (!releaseVersion || !Number.isInteger(teamId) || teamId <= 0 || !releasedAt || !evidence) continue
    const releaseUrl = typeof evidence.release?.url === 'string' ? evidence.release.url.trim() : ''
    const releaseTag = typeof evidence.release?.tag === 'string' ? evidence.release.tag.trim() : ''
    if (!releaseUrl || releaseTag !== releaseVersion) continue
    const taskIds = Array.isArray(row.taskIds)
      ? [...new Set(row.taskIds.filter((id): id is string => typeof id === 'string' && !!id.trim()).map((id) => id.trim()))]
      : []
    const assets = Array.isArray(evidence.assets)
      ? evidence.assets.flatMap((asset) => {
          if (!asset || typeof asset !== 'object') return []
          const name = typeof asset.name === 'string' ? asset.name.trim() : ''
          const url = typeof asset.url === 'string' ? asset.url.trim() : ''
          if (!name || !url) return []
          const sha256 = typeof asset.sha256 === 'string' && asset.sha256.trim() ? asset.sha256.trim() : undefined
          return [{ name, url, sha256 }]
        })
      : []
    const associations = Array.isArray(evidence.associations)
      ? evidence.associations.flatMap((association) => {
          if (!association || typeof association !== 'object') return []
          const associationTeamId = Number(association.teamId)
          const taskId = typeof association.taskId === 'string' ? association.taskId.trim() : ''
          if (!Number.isInteger(associationTeamId) || associationTeamId <= 0 || !taskId || association.reviewed !== true) return []
          const commits = Array.isArray(association.commits)
            ? [...new Set(association.commits.filter((sha): sha is string => typeof sha === 'string' && /^[0-9a-f]{7,64}$/i.test(sha)))]
            : []
          const prUrl = typeof association.pr?.url === 'string' ? association.pr.url.trim() : ''
          const prNumber = Number(association.pr?.number)
          const pr = prUrl
            ? { url: prUrl, ...(Number.isInteger(prNumber) && prNumber > 0 ? { number: prNumber } : {}) }
            : undefined
          if (!pr && commits.length === 0) return []
          return [{ teamId: associationTeamId, taskId, pr, commits, reviewed: true as const }]
        })
      : []
    if (!Array.isArray(row.taskIds) || taskIds.length !== row.taskIds.length || assets.length === 0 || associations.length === 0) continue
    // 回执是已登记的原始事实；保留键序和证据内容，避免普通保存重写证据。
    out.push(item as ReleaseRegistration)
  }
  return out
}

const REQUIREMENT_KIND_SET = new Set<string>(['RR', 'IR', 'US'])
const REQUIREMENT_DECISION_SET = new Set<string>(['accepted', 'returned', 'held'])
const EXTERNAL_ISSUE_STATUS_SET = new Set<string>(['pending', 'synced', 'conflict', 'error'])

function trimText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function textOrUndefined(value: unknown): string | undefined {
  const text = trimText(value)
  return text ? text : undefined
}

function nullableText(value: unknown): string | null {
  const text = trimText(value)
  return text ? text : null
}

function normalizeRequirementKind(value: unknown): RequirementKind | undefined {
  const text = trimText(value)
  return REQUIREMENT_KIND_SET.has(text) ? text as RequirementKind : undefined
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/** 出站映射规范化：宽容保留未知子字段，只校验身份必需项。 */
export function normalizeExternalIssue(raw: unknown): ExternalIssueRef | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const value = raw as Record<string, unknown>
  const instanceUrl = trimText(value.instanceUrl)
  const repository = trimText(value.repository)
  const url = trimText(value.url)
  const marker = trimText(value.marker)
  const issueId = positiveInt(value.issueId)
  const number = positiveInt(value.number)
  if (!instanceUrl || !repository || !url || !marker || !issueId || !number) return undefined
  const status = EXTERNAL_ISSUE_STATUS_SET.has(trimText(value.status))
    ? trimText(value.status) as ExternalIssueRef['status']
    : 'pending'
  return {
    ...value,
    instanceUrl,
    repository,
    repositoryId: positiveInt(value.repositoryId),
    issueId,
    number,
    url,
    marker,
    status,
    lastPushedAt: textOrUndefined(value.lastPushedAt),
    lastProjectedHash: textOrUndefined(value.lastProjectedHash),
    projectionMode: value.projectionMode === 'reference' ? 'reference' : undefined,
    remoteUpdatedAt: textOrUndefined(value.remoteUpdatedAt),
    error: textOrUndefined(value.error),
  }
}

/** 待受理队列：按来源去重、只保留最小字段、上限 100，避免撑大 skeleton。 */
export function normalizePendingIssues(raw: unknown): PendingIssue[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: PendingIssue[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const value = item as Record<string, unknown>
    const sourceKey = trimText(value.sourceKey)
    const instanceUrl = trimText(value.instanceUrl)
    const repository = trimText(value.repository)
    const issueId = positiveInt(value.issueId)
    const number = positiveInt(value.number)
    const url = trimText(value.url)
    const title = trimText(value.title)
    const firstSeenAt = trimText(value.firstSeenAt)
    if (!sourceKey || !instanceUrl || !repository || !issueId || !number || !url || !title || !firstSeenAt) continue
    if (seen.has(sourceKey)) continue
    seen.add(sourceKey)
    out.push({
      sourceKey,
      instanceUrl,
      repository,
      issueId,
      number,
      url,
      title,
      body: textOrUndefined(value.body),
      state: value.state === 'closed' ? 'closed' : 'open',
      labels: Array.isArray(value.labels)
        ? [...new Set(value.labels.filter((label): label is string => typeof label === 'string' && !!label.trim()).map((label) => label.trim()))]
        : [],
      author: textOrUndefined(value.author),
      updatedAt: textOrUndefined(value.updatedAt),
      firstSeenAt,
      status: value.status === 'ignored' ? 'ignored' : 'pending',
    })
    if (out.length >= 100) break
  }
  return out
}

/** BUG 单归一化：按 sourceKey 去重，校验来源身份；本地状态/负责人非法时回退到默认值。 */
export function normalizeBugs(raw: unknown): BugTicket[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: BugTicket[] = []
  const statusSet = new Set<BugStatus>(BUG_STATUSES)
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const value = item as Record<string, unknown>
    const rawSourceKey = trimText(value.sourceKey)
    const issueId = positiveInt(value.issueId)
    const number = positiveInt(value.number)
    const instanceUrl = trimText(value.instanceUrl)
    const repository = trimText(value.repository)
    const url = trimText(value.url)
    const title = trimText(value.title)
    const firstSeenAt = trimText(value.firstSeenAt)
    const rawBugKey = trimText(value.bugKey)
    const platformOnly = parseWorkItemKey(rawBugKey)?.kind === 'BUG' && (!rawSourceKey || rawSourceKey === `platform:${rawBugKey}`)
    const sourceKey = rawSourceKey || (platformOnly ? `platform:${rawBugKey}` : '')
    if (!sourceKey || !title || !firstSeenAt) continue
    if (!platformOnly && (!instanceUrl || !repository || !issueId || !number || !url)) continue
    if (seen.has(sourceKey)) continue
    seen.add(sourceKey)
    const severity: Priority = value.severity === 'P0' || value.severity === 'P1' || value.severity === 'P3'
      ? value.severity
      : 'P2'
    const status: BugStatus = typeof value.status === 'string' && statusSet.has(value.status as BugStatus)
      ? value.status as BugStatus
      : 'analysis'
    out.push({
      id: trimText(value.id) || `bug:${sourceKey}`,
      sourceKey,
      instanceUrl: instanceUrl || '',
      repository: repository || '',
      issueId: issueId || 0,
      number: number || 0,
      url: url || '',
      title,
      sourceState: value.sourceState === 'closed' ? 'closed' : 'open',
      requesterId: textOrUndefined(value.requesterId),
      reporterLogin: textOrUndefined(value.reporterLogin),
      bugKey: parseWorkItemKey(rawBugKey)?.kind === 'BUG' ? rawBugKey : undefined,
      externalIssue: normalizeExternalIssue(value.externalIssue),
      repositoryId: positiveInt(value.repositoryId) || undefined,
      sdd: normalizeSdd(value.sdd),
      workflowCancelled: value.workflowCancelled === true,
      linkageVersion: textOrUndefined(value.linkageVersion),
      executionMode: value.executionMode === 'native' || value.executionMode === 'standard' ? value.executionMode : undefined,
      executionCycle: positiveInt(value.executionCycle) || undefined,
      deliveryStatus: textOrUndefined(value.deliveryStatus),
      ...(value.workflowManaged === true ? { workflowManaged: true } : {}),
      origin: value.origin === 'platform' || platformOnly ? 'platform' : 'gitea',
      labels: Array.isArray(value.labels)
        ? [...new Set(value.labels.filter((label): label is string => typeof label === 'string' && !!label.trim()).map((label) => label.trim()))]
        : [],
      severity,
      status,
      assigneeId: textOrUndefined(value.assigneeId) ?? null,
      note: textOrUndefined(value.note),
      workload: typeof value.workload==='number'&&Number.isFinite(value.workload)&&value.workload>=0?value.workload:undefined,
      monthlyEstimates: value.monthlyEstimates&&typeof value.monthlyEstimates==='object'&&!Array.isArray(value.monthlyEstimates)?value.monthlyEstimates as Record<string,number>:undefined,
      foundInVersion: bugVersion(value.foundInVersion),
      fixedInVersion: fixedBugVersion(value),
      releasedAt: textOrUndefined(value.releasedAt),
      releaseVersion: textOrUndefined(value.releaseVersion),
      releaseRegistrationId: textOrUndefined(value.releaseRegistrationId),
      executionHistory: Array.isArray(value.executionHistory) ? value.executionHistory : undefined,
      pullRequests: normalizePullRequests(value.pullRequests),
      prNumbers: Array.isArray(value.prNumbers)
        ? [...new Set(value.prNumbers.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
        : [],
      commitShas: Array.isArray(value.commitShas)
        ? [...new Set(value.commitShas.filter((sha): sha is string => typeof sha === 'string' && /^[0-9a-f]{7,40}$/i.test(sha)))]
        : [],
      iteration: textOrUndefined(value.iteration) ?? null,
      sourceTaskId: textOrUndefined(value.sourceTaskId),
      firstSeenAt,
      updatedAt: textOrUndefined(value.updatedAt),
      syncedAt: textOrUndefined(value.syncedAt) ?? firstSeenAt,
    })
    if (out.length >= 500) break
  }
  return out
}

/** 补齐旧数据缺失的字段：需求池阶段、需求设计、任务特性归属、成员月度管道、任务工作量、迭代（按月）。 */
export function normalizeData(data: SandboxData): SandboxData {
  const features = normalizeFeatures(data.features)
  const featureIds = new Set(features.map((f) => f.id))
  const { stages, poolId, remap } = normalizeStages(data.stages)
  return {
    ...data,
    features,
    stages,
    members: data.members.map((m) => ({
      ...m,
      monthlyCapacity: Number.isFinite(m.monthlyCapacity) && m.monthlyCapacity >= 0
        ? m.monthlyCapacity
        : DEFAULT_MONTHLY_CAPACITY,
      hidden: m.hidden === true,
    })),
    tasks: data.tasks.map((t) => {
      const stageId = remap.get(t.stageId) ?? t.stageId
      const inPool = poolId !== null && stageId === poolId
      const rawKind = trimText(t.kind)
      const explicitKind = normalizeRequirementKind(rawKind)
      // 未知 kind 原样保留，避免旧客户端滚动发布时把新类型写回成 US；界面按 US 处理。
      const kind = (explicitKind ?? (rawKind || 'US')) as RequirementKind
      // 只有“没有显式 kind、但有 Gitea 快照且没有出站映射”的历史任务才锁定为 legacy；
      // 新任务即使拿到 gitea 快照，也仍是平台管理。
      const legacySource = t.legacySource === true
        || (t.legacySource === undefined && !explicitKind && !!t.gitea && !t.externalIssue)
      return {
        ...t,
        stageId,
        kind,
        legacySource,
        parentId: t.parentId === undefined ? undefined : nullableText(t.parentId),
        requirementKey: textOrUndefined(t.requirementKey),
        requirementStatus: textOrUndefined(t.requirementStatus)
          ?? (kind === 'RR' ? 'submitted' : kind === 'IR' ? 'initial' : undefined),
        sourceChannel: textOrUndefined(t.sourceChannel),
        requesterId: t.requesterId === undefined ? undefined : nullableText(t.requesterId),
        recipientId: t.recipientId === undefined ? undefined : nullableText(t.recipientId),
        expectedAt: t.expectedAt === undefined ? undefined : nullableText(t.expectedAt),
        decision: REQUIREMENT_DECISION_SET.has(trimText(t.decision))
          ? trimText(t.decision) as RequirementDecision
          : undefined,
        decisionNote: textOrUndefined(t.decisionNote),
        decidedBy: textOrUndefined(t.decidedBy),
        decidedAt: textOrUndefined(t.decidedAt),
        committedAt: textOrUndefined(t.committedAt),
        committedBy: textOrUndefined(t.committedBy),
        storyRole: textOrUndefined(t.storyRole),
        storyActivity: textOrUndefined(t.storyActivity),
        storyValue: textOrUndefined(t.storyValue),
        externalIssue: normalizeExternalIssue(t.externalIssue),
        sdd: normalizeSdd(t.sdd),
        design: typeof t.design === 'string' ? t.design : '',
        acceptanceCriteria:
          typeof t.acceptanceCriteria === 'string' ? t.acceptanceCriteria : '',
        reviewStatus:
          t.reviewStatus === 'passed' || t.reviewStatus === 'waived' ? t.reviewStatus : 'pending',
        reviewNote: typeof t.reviewNote === 'string' ? t.reviewNote : '',
        reviewedBy: typeof t.reviewedBy === 'string' ? t.reviewedBy : undefined,
        reviewedAt: typeof t.reviewedAt === 'string' ? t.reviewedAt : undefined,
        workload: Number.isFinite(t.workload) && t.workload >= 0
          ? t.workload
          : inPool ? 0 : DEFAULT_TASK_WORKLOAD,
        iteration: typeof t.iteration === 'string' && t.iteration.trim() ? t.iteration.trim() : null,
        // 指向不存在特性的引用按「未归特性」处理，避免看板出现幽灵行
        featureId: typeof t.featureId === 'string' && featureIds.has(t.featureId) ? t.featureId : null,
        releasedAt: typeof t.releasedAt === 'string' && t.releasedAt.trim() ? t.releasedAt.trim() : null,
        releaseVersion: typeof t.releaseVersion === 'string' && t.releaseVersion.trim() ? t.releaseVersion.trim() : null,
        releaseRegistrationId:
          typeof t.releaseRegistrationId === 'string' && /^[0-9a-f]{64}$/i.test(t.releaseRegistrationId.trim())
            ? t.releaseRegistrationId.trim().toLowerCase()
            : null,
        blockedReason: typeof t.blockedReason === 'string' ? t.blockedReason : '',
        stageEnteredAt: typeof t.stageEnteredAt === 'string' && t.stageEnteredAt.trim() ? t.stageEnteredAt : undefined,
        prNumbers: Array.isArray(t.prNumbers)
          ? [...new Set(t.prNumbers.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
          : [],
        commitShas: Array.isArray(t.commitShas)
          ? [...new Set(t.commitShas.filter((s): s is string => typeof s === 'string' && /^[0-9a-f]{7,40}$/i.test(s)))]
          : [],
        gitea: normalizeGiteaIssue(t.gitea),
        pullRequests: normalizePullRequests(t.pullRequests),
      }
    }),
    iteration: normalizeIteration(data.iteration),
    schedule: normalizeSchedule(data.schedule),
    packages: normalizePackages(data.packages),
    releaseRegistrations: normalizeReleaseRegistrations(data.releaseRegistrations),
    syncHealth: normalizeSyncHealth(data.syncHealth),
    pendingIssues: normalizePendingIssues(data.pendingIssues),
    bugs: normalizeBugs(data.bugs),
    requirementSchemaVersion: typeof data.requirementSchemaVersion === 'number'
      && Number.isInteger(data.requirementSchemaVersion)
      && data.requirementSchemaVersion > 0
      ? data.requirementSchemaVersion
      : 1,
  }
}

export function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `id-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export function todayStr(): string {
  const d = new Date()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${m}-${day}`
}

export function isOverdue(task: Task, stages: Stage[]): boolean {
  if (!task.dueDate) return false
  const stage = stages.find((s) => s.id === task.stageId)
  if (stage?.isDone) return false
  return task.dueDate < todayStr()
}

export function daysUntil(dateStr: string): number {
  const today = new Date(todayStr())
  const target = new Date(dateStr)
  return Math.round((target.getTime() - today.getTime()) / 86400000)
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/* ------------------------- 双轨排期（独立维度） ------------------------- */

/** 排期条目类别（决定甘特配色） */
export type ScheduleKind =
  | 'analysis' // 需求分析 / 串讲 / 定范围
  | 'dev' // 需求开发 / 修复期
  | 'test' // 需求测试 / 闭环 / 联调
  | 'ship' // 月末 release 出包 / 发布 / 文档发布
  | 'doc' // 文档初稿 / 审校
  | 'research' // 历史预研轨（不再生成，仅兼容旧数据）
  | 'borrow' // 借调
  | 'holiday' // 法定假期
  | 'milestone' // 单点里程碑（截止 / 冻结等）

export const SCHEDULE_KIND_META: Record<ScheduleKind, { label: string; color: string }> = {
  analysis: { label: '需求分析/串讲', color: '#64748b' },
  dev: { label: '需求开发/修复期', color: '#475569' },
  test: { label: '测试/闭环/联调', color: '#b45309' },
  ship: { label: '出包/发布', color: '#0f766e' },
  doc: { label: '文档', color: '#94a3b8' },
  research: { label: '历史预研', color: '#0f766e' },
  borrow: { label: '借调', color: '#94a3b8' },
  holiday: { label: '法定假期', color: '#b91c1c' },
  milestone: { label: '里程碑/截止/冻结', color: '#1e293b' },
}

export const SCHEDULE_KINDS = Object.keys(SCHEDULE_KIND_META) as ScheduleKind[]

/** 排期分组：一个月度 release 火车 / 预研轨 / 假期行 */
export interface ScheduleGroup {
  id: string
  name: string
  /** 副标题，如时间范围与口径 */
  subtitle?: string
}

/** 甘特条目：分组内某一行上的一段日期区间；point=true 时以节点 ◆ 展示 */
export interface ScheduleEntry {
  id: string
  groupId: string
  /** 行名（如 需求开发（main）） */
  row: string
  /** 条内文案（如 需求开发 / 转需求截止） */
  label: string
  /** 开始日期 YYYY-MM-DD */
  start: string
  /** 结束日期（含）；单点条目 = start */
  end: string
  kind: ScheduleKind
  point?: boolean
  note?: string
}

/** 里程碑：精确到日，用于倒计时与节点清单（可带 endDate 表示区间） */
export interface ScheduleMilestone {
  id: string
  /** 日期 YYYY-MM-DD */
  date: string
  /** 结束日期（区间型节点，如 12/14–24 联调窗口） */
  endDate?: string
  /** 所属版本（月度 release，如 2026-10）；通用节点为空串 */
  version: string
  /** 类型，如 需求分析 / 需求冻结 / release 发布 / 假期 */
  kind: string
  event: string
  /** 交付物 / 说明 */
  detail?: string
}

/** 卡点责任人：一个卡点一个最终责任人；具体人名由 PL 在每个 release 启动时指定 */
export interface ScheduleCheckpoint {
  id: string
  /** 卡点名，如 W2 末需求范围截止 */
  name: string
  /** 时间口径，如 W1 / W2 末 / W3 末 / 月末 */
  when: string
  /** 最终责任人角色 */
  owner: string
  /** 配合角色 */
  support?: string
  /** 判定 / 产出 */
  gate: string
}

export interface ScheduleData {
  groups: ScheduleGroup[]
  entries: ScheduleEntry[]
  milestones: ScheduleMilestone[]
  checkpoints: ScheduleCheckpoint[]
  /** 按「迭代名::阶段名」保存当前阶段要做的事，例如 { '2026-11::验证与迭代回顾': '完成全量回归…' } */
  phaseNotes?: Record<string, string>
}

export const DEFAULT_CHECKPOINTS: ScheduleCheckpoint[] = [
  { id: 'cp-pool', name: '需求收口（泳道图 / Gitea）', when: '随时', owner: 'PL / 产品', gate: '需求进池；未挂 release = 待排' },
  { id: 'cp-baseline', name: 'W1 需求串讲 + 需求基线', when: 'W1', owner: 'PL / 产品', support: '开发 / 测试', gate: '口径一致；基线锁定' },
  { id: 'cp-scope', name: 'W2 末 需求范围截止', when: 'W2 末', owner: 'PL / 产品', support: '开发', gate: '不再加需求' },
  { id: 'cp-feat', name: 'feat 分支评审', when: '按需', owner: 'PL', support: '开发', gate: '允许拉 feat' },
  { id: 'cp-code', name: 'W3 末 代码合入截止 + main 冻结', when: 'W3 末', owner: '开发负责人', support: 'PL', gate: 'main 冻结；只修 P1/P2' },
  { id: 'cp-special', name: 'release_xxx 特殊版本评审', when: '按需', owner: 'XM / PM', support: '开发', gate: '允许从 tag 拉 release_xxx' },
  { id: 'cp-accept', name: 'W4 验收', when: 'W4', owner: '测试负责人', support: '开发', gate: '自动化 + 手工通过' },
  { id: 'cp-release', name: '月末发包（release 分支 + tag）', when: '月末', owner: 'CIE', support: '开发', gate: '从 main 切 release；打包 + smoke；tag 已打' },
  { id: 'cp-doc', name: '文档随版本', when: '全程 / 发布', owner: '文档 owner', support: '开发 / 测试', gate: 'spec 变更已倒推；文档 online' },
]

export const EMPTY_SCHEDULE: ScheduleData = {
  groups: [],
  entries: [],
  milestones: [],
  checkpoints: DEFAULT_CHECKPOINTS,
  phaseNotes: {},
}

/**
 * 月度 release 环节：每月按此循环一次，月末出稳定版本。
 * W4 的「下月需求分析」产出即下月 W1 串讲的输入，形成月度流水闭环。
 */
export interface IterPhase {
  /** 环节名 */
  name: string
  /** 时间口径，如 W1 周二 / W4 周五 */
  when: string
  /** 覆盖的月内周次，用于判断当前周处于哪个环节 */
  weeks: number[]
  /** 说明 */
  desc: string
}

export const ITER_PHASES: IterPhase[] = [
  {
    name: '需求串讲 + 需求基线',
    when: 'W1',
    weeks: [1],
    desc: '需求 / 方案 / 用例一次对齐；会后建立需求基线，锁定本月范围',
  },
  {
    name: '需求开发',
    when: 'W1–W3',
    weeks: [1, 2, 3],
    desc: 'main 开发；每日构建 trial；W3 结束前完成自测 + 冒烟，W4 只验证不开发',
  },
  {
    name: '需求范围截止',
    when: 'W2 末',
    weeks: [2],
    desc: '不再加新需求；已基线内的需求继续开发、合入',
  },
  {
    name: '代码合入截止 / 需求冻结',
    when: 'W3 末',
    weeks: [3],
    desc: 'main 封口，进入冻结；月末再从 main 切 release 分支；之后只修 P1/P2',
  },
  {
    name: '需求测试',
    when: 'W4',
    weeks: [4],
    desc: '自动化 + 手工验收，发现的 bug 优先修复',
  },
  {
    name: '月末发包',
    when: '月末最后工作日',
    weeks: [4],
    desc: '从 main 切 release/YYYY-MM，打包并做 smoke；范围只砍、日期不动',
  },
  {
    name: '下月需求分析',
    when: 'W4',
    weeks: [4],
    desc: '与测试 / 出包并行；W4 修 bug 优先于本环节，是唯一可让位的一环',
  },
]

/** 月度 release 循环铁律（速览卡底部提示） */
export const ITER_CYCLE_RULES = [
  '每月一个发包批次：W1 串讲并建立需求基线，月末最后一个工作日从 main 切 release 出包',
  'W2 末需求范围截止：不再加新需求；已基线内的需求继续开发、合入',
  'W3 末代码合入截止 + main 冻结：月末再从 main 切 release 分支；之后只修 P1/P2',
  'W4 只验证不开发；修 bug 永远优先于下月需求分析——分析是唯一可让位的环节',
  '发包锚定月末最后一个工作日，只砍范围、不砍日期；五周月的第 5 周与假期作为缓冲',
]

/** 本月第几周（W1–W5，从 iteration.startDate 起每 7 天一周；未开始为 0） */
export function iterationWeekNo(it: Iteration, today = todayStr()): number {
  const elapsed = dateDiffDays(it.startDate, today)
  if (elapsed < 0) return 0
  return Math.min(5, Math.floor(elapsed / 7) + 1)
}

/** 任务是否属于当前迭代：未挂载视为当前迭代工作；挂到其他迭代的不参与当前迭代风险与统计 */
export function isCurrentIterationTask(task: Task, iteration: Iteration): boolean {
  return !task.iteration || task.iteration === iteration.name
}

/** 下一个月的迭代（名称 YYYY-MM，1 号至月末），用于一键滚动迭代 */
export function nextMonthIteration(current?: Iteration): Iteration {
  const base = current ?? currentMonthIteration()
  const y = Number(base.startDate.slice(0, 4))
  const m = Number(base.startDate.slice(5, 7)) // 1-based
  const first = new Date(Date.UTC(y, m, 1)) // m 作为 0-based 月份索引即下月
  const ny = first.getUTCFullYear()
  const nm = first.getUTCMonth() // 0-based
  const lastDay = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate()
  return {
    name: `${ny}-${pad2(nm + 1)}`,
    startDate: `${ny}-${pad2(nm + 1)}-01`,
    endDate: `${ny}-${pad2(nm + 1)}-${pad2(lastDay)}`,
  }
}

function fmtUTC(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
}

/** 日期 + n 天（YYYY-MM-DD 算术） */
export function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr)
  d.setUTCDate(d.getUTCDate() + n)
  return fmtUTC(d)
}

/** 给定日期所在周的周一 */
export function mondayOf(dateStr: string): string {
  if (!isValidDateStr(dateStr)) return dateStr
  const dow = new Date(dateStr).getUTCDay() // 0 = 周日
  return addDays(dateStr, dow === 0 ? -6 : 1 - dow)
}

/** 排期覆盖的所有周（周一日期升序），由条目与里程碑的日期范围推导 */
export function scheduleWeeks(schedule: ScheduleData): string[] {
  const dates = [
    ...schedule.entries.flatMap((e) => [e.start, e.end]),
    ...schedule.milestones.map((m) => m.date),
  ].filter((d) => isValidDateStr(d))
  if (dates.length === 0) return []
  const min = dates.reduce((a, b) => (a < b ? a : b))
  const max = dates.reduce((a, b) => (a > b ? a : b))
  const weeks: string[] = []
  for (let w = mondayOf(min), i = 0; w <= mondayOf(max) && i < 300; w = addDays(w, 7), i++) {
    weeks.push(w)
  }
  return weeks
}

/** 日期落在第几周（周列索引）；早于首周返回 0，晚于末周返回 -1 */
export function weekIndexFor(weeks: string[], dateStr: string): number {
  if (weeks.length === 0 || !isValidDateStr(dateStr)) return -1
  const mon = mondayOf(dateStr)
  if (mon > weeks[weeks.length - 1]) return -1
  let i = weeks.length - 1
  while (i > 0 && weeks[i] > mon) i--
  return i
}

/** 覆盖某日的条目（start ≤ d ≤ end） */
export function entriesOnDate(entries: ScheduleEntry[], d: string): ScheduleEntry[] {
  return entries.filter((e) => isValidDateStr(e.start) && isValidDateStr(e.end) && e.start <= d && d <= e.end)
}

/** 即将到来（含进行中）的里程碑，按日期升序 */
export function upcomingMilestones(ms: ScheduleMilestone[], d: string, limit = 4): ScheduleMilestone[] {
  return [...ms]
    .filter((m) => isValidDateStr(m.date) && (m.endDate ?? m.date) >= d)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, limit)
}

/** 校验并规范化排期数据：剔除非法日期条目、保证 end ≥ start、补齐空结构 */
export function normalizeSchedule(raw: ScheduleData | undefined | null): ScheduleData {
  if (!raw || !Array.isArray(raw.groups) || !Array.isArray(raw.entries) || !Array.isArray(raw.milestones)) {
    return EMPTY_SCHEDULE
  }
  const entries = raw.entries
    .filter((e) => e && isValidDateStr(e.start) && isValidDateStr(e.end))
    .map((e) => {
      let row = String(e.row || '').trim() || '未命名行'
      let label = String(e.label || '').trim() || e.start.slice(5)
      let note = e.note
      if (e.id.endsWith('-range')) {
        if (label === '定范围') {
          label = '需求基线（定范围）'
          note = '需求池按交付核心产能排；同日锁定范围；打包时按插件清单裁剪不稳定插件'
        }
        if (row === '定范围（月度需求池）') row = '需求基线（月度需求池）'
      } else if (e.id.endsWith('-cutoff') && label === '转需求合入截止') {
        label = '需求范围截止'
        note = '不再加新需求；已基线内的需求继续开发、合入'
      } else if (e.id.endsWith('-freeze')) {
        if (label === '需求冻结') {
          label = '代码合入截止 + 需求冻结'
          note = '代码合入截止，切 release 分支；之后只修 P1/P2'
        }
        if (row === '需求冻结·切分支') row = '代码合入截止·需求冻结'
      }
      return {
        ...e,
        row,
        label,
        note,
        start: e.start <= e.end ? e.start : e.end,
        end: e.end >= e.start ? e.end : e.start,
      }
    })
  const milestones = raw.milestones
    .filter((m) => m && isValidDateStr(m.date))
    .map((m) => {
      let event = String(m.event || '').trim() || m.date
      let detail = m.detail
      if (m.id.endsWith('-range') && event.includes('定范围')) {
        event = event.replace('定范围', '需求串讲 + 需求基线')
        detail = '需求池按交付核心产能排；打包时按插件清单裁剪不稳定插件；会后基线锁定'
      } else if (m.id.endsWith('-cutoff') && event === '转需求合入截止') {
        event = '需求范围截止'
        detail = '不再加新需求；已基线内的需求继续开发、合入'
      } else if (m.id.endsWith('-freeze') && event.startsWith('需求冻结')) {
        event = event.replace('需求冻结', '代码合入截止 + 需求冻结')
        detail = '代码合入截止，切 release 分支；之后只修 P1/P2'
      }
      return {
        ...m,
        version: String(m.version ?? '').trim(),
        kind: String(m.kind || '').trim() || '节点',
        event,
        detail,
      }
    })
  const checkpoints = Array.isArray(raw.checkpoints) && raw.checkpoints.length > 0
    ? raw.checkpoints
        .filter((c) => c && typeof c === 'object')
        .map((c, i) => ({
          id: String(c.id || `cp-${i}`),
          name: String(c.name || '').trim() || '未命名卡点',
          when: String(c.when || '').trim() || '',
          owner: String(c.owner || '').trim() || '待定',
          support: String(c.support || '').trim() || undefined,
          gate: String(c.gate || '').trim() || '',
        }))
    : DEFAULT_CHECKPOINTS.map((c) => ({ ...c }))
  // 阶段备注是可编辑的本地计划内容：非法值丢弃，正常值裁剪长度，避免脏数据撑大团队包
  const phaseNotes: Record<string, string> = {}
  if (raw.phaseNotes && typeof raw.phaseNotes === 'object' && !Array.isArray(raw.phaseNotes)) {
    for (const [key, value] of Object.entries(raw.phaseNotes)) {
      const text = typeof value === 'string' ? value.trim() : ''
      if (key && key.length <= 200 && text) phaseNotes[key] = text.slice(0, 2000)
    }
  }
  return {
    groups: raw.groups.map((g) => ({ ...g, name: String(g.name || '').trim() || '未命名分组', subtitle: g.subtitle })),
    entries,
    milestones,
    checkpoints,
    phaseNotes,
  }
}

/* ----------------------------------------------------------------------- */


function isValidDateStr(s: unknown): s is string {
  return typeof s === 'string' && DATE_RE.test(s) && !Number.isNaN(Date.parse(s))
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 当月迭代：名称为 YYYY-MM，开始=1 号，交付=当月最后一天 */
export function currentMonthIteration(): Iteration {
  const d = new Date()
  const y = d.getFullYear()
  const m = d.getMonth()
  const lastDay = new Date(y, m + 1, 0).getDate()
  const mm = pad2(m + 1)
  return { name: `${y}-${mm}`, startDate: `${y}-${mm}-01`, endDate: `${y}-${mm}-${pad2(lastDay)}` }
}

/** 校验并规范化迭代配置；缺失或非法（含开始晚于交付）时回退到当月 */
export function normalizeIteration(it: Iteration | undefined | null): Iteration {
  if (it && isValidDateStr(it.startDate) && isValidDateStr(it.endDate) && it.startDate <= it.endDate) {
    return {
      name: typeof it.name === 'string' && it.name.trim() ? it.name.trim() : it.startDate.slice(0, 7),
      startDate: it.startDate,
      endDate: it.endDate,
    }
  }
  return currentMonthIteration()
}

/** 两个 YYYY-MM-DD 之间的整天数（b - a）；非法日期返回 0 */
export function dateDiffDays(a: string, b: string): number {
  const d = Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400000)
  return Number.isFinite(d) ? d : 0
}

function clampPct(n: number): number {
  return Math.max(0, Math.min(100, n))
}

/** 迭代整体时间进度与剩余天数 */
export function iterationProgress(
  it: Iteration,
  today = todayStr(),
): { timeProgress: number; daysLeft: number; totalDays: number } {
  const totalDays = Math.max(1, dateDiffDays(it.startDate, it.endDate))
  const timeProgress = clampPct((dateDiffDays(it.startDate, today) / totalDays) * 100)
  const daysLeft = dateDiffDays(today, it.endDate)
  return { timeProgress, daysLeft, totalDays }
}

/**
 * 工作项迭代风险：按该工作项在迭代内的可用时间推算应达进度，对比实际进度；
 * 临近或超过交付日期仍未完成则直接判高风险。完成态不参与判断。
 */
export function taskRisk(task: Task, iteration: Iteration, stages: Stage[], today = todayStr()): RiskInfo {
  const { timeProgress, daysLeft } = iterationProgress(iteration, today)
  const created = typeof task.createdAt === 'string' ? task.createdAt.slice(0, 10) : iteration.startDate
  const taskStart = created > iteration.startDate ? created : iteration.startDate
  const span = Math.max(1, dateDiffDays(taskStart, iteration.endDate))
  const expected = clampPct((dateDiffDays(taskStart, today) / span) * 100)
  const gap = expected - task.progress
  const stage = stages.find((s) => s.id === task.stageId)
  const base = { timeProgress, expected, daysLeft, gap }

  // RR/IR 不在执行管道里，不参与交付风险判断。
  if (!isExecutionKind(kindOf(task))) return { ...base, level: 'none' }

  // 完成只认阶段：100% 进度不等于需求已验收。
  if (stage?.isDone) return { ...base, level: 'none' }

  let level: RiskLevel = 'none'
  if (daysLeft < 0) level = 'risk'                              // 已过交付日期
  else if (daysLeft <= 1) level = 'risk'                        // 今天/明天交付仍未完成
  else if (daysLeft <= 3 && task.progress < 70) level = 'risk'  // 3 天内且进度偏低
  else if (gap >= 35) level = 'risk'                            // 进度严重滞后于时间
  else if (gap >= 15) level = 'warn'
  else if (daysLeft <= 5 && task.progress < 50) level = 'warn'
  return { ...base, level }
}

/** 功能特性的派生汇总：完成项、按工作量加权的整体进度、风险子项数。 */
export interface FeatureRollup {
  total: number
  done: number
  /** 0-100，按工作量加权；无工作量时取算术平均 */
  progress: number
  workload: number
  /** 高风险子项数 */
  risk: number
  /** 预警子项数 */
  warn: number
  /** 逾期子项数 */
  overdue: number
}

export function featureRollup(featureTasks: Task[], stages: Stage[], iteration: Iteration): FeatureRollup {
  let total = 0
  let done = 0
  let workload = 0
  let weighted = 0
  let progressSum = 0
  let risk = 0
  let warn = 0
  let overdue = 0

  for (const t of featureTasks) {
    // 特性进度只由 US 派生；BUG 在 Gitea 仓库 Issue 直接跟踪，RR/IR 是需求定义层。
    if (kindOf(t) !== 'US') continue
    total++
    const wl = Number.isFinite(t.workload) ? t.workload : 0
    workload += wl
    weighted += t.progress * wl
    progressSum += t.progress
    const stage = stages.find((s) => s.id === t.stageId)
    // 完成计数只认完成阶段，避免 100% 进度被误当成业务验收。
    const isDone = !!stage?.isDone
    if (isDone) {
      done++
      continue
    }
    if (isOverdue(t, stages)) overdue++
    if (isCurrentIterationTask(t, iteration)) {
      const level = taskRisk(t, iteration, stages).level
      if (level === 'risk') risk++
      else if (level === 'warn') warn++
    }
  }

  const progress =
    total === 0 ? 0 : workload > 0 ? Math.round(weighted / workload) : Math.round(progressSum / total)
  return { total, done, progress, workload, risk, warn, overdue }
}
