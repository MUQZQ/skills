import type { RequirementKind, Stage, Task } from '@/types'
import { nextWorkItemKey } from '../../../integrations/business-key.mjs'

export const REQUIREMENT_KINDS: RequirementKind[] = ['RR', 'IR', 'US']

export const KIND_META: Record<
  RequirementKind,
  { label: string; short: string; className: string; dot: string }
> = {
  RR: { label: '原始需求', short: 'RR', className: 'bg-rose-50 text-rose-700 border-rose-200', dot: '#e11d48' },
  IR: { label: '初始需求', short: 'IR', className: 'bg-violet-50 text-violet-700 border-violet-200', dot: '#7c3aed' },
  US: { label: '用户故事', short: 'US', className: 'bg-blue-50 text-blue-700 border-blue-200', dot: '#2563eb' },
}

export const STATUS_META: Record<RequirementKind, Record<string, string>> = {
  RR: {
    submitted: '已提交',
    analyzing: '分析中',
    planning: '规划中',
    implementing: '实现中',
    delivering: '交付中',
    accepting: '验收中',
    closed: '已关闭',
    returned: '已退回',
    held: '已挂起',
  },
  IR: {
    initial: '初始',
    analyzing: '分析中',
    developing: '开发中',
    testing: '测试中',
    done: '已完成',
  },
  US: {
    'await-release': '待发布',
    'rolled-back': '已回滚',
    'release-partial': '部分发布异常',
    initial: '初始',
    analyzing: '分析中',
    ready: '已就绪',
    developing: '开发中',
    testing: '测试中',
    done: '已完成',
  },
}

export type SourceMode = 'platform' | 'legacy'

export function kindOf(task: Pick<Task, 'kind'>): RequirementKind {
  return task.kind === 'RR' || task.kind === 'IR' || task.kind === 'US'
    ? task.kind
    : 'US'
}

export function isExecutionKind(kind: string | null | undefined): boolean {
  // BUG 由 Gitea 仓库 Issue 直接承载，不进入平台执行管道。
  return kind === 'US'
}

export function isRequirementKind(kind: string | null | undefined): boolean {
  return kind === 'RR' || kind === 'IR'
}

/**
 * 是否属于显式需求链路：RR/IR 本身，或已建编号/已挂上级的 US。
 * 迁移前的历史 US 没有编号和上级，默认折叠在“历史执行项”里，避免淹没原始需求视图。
 */
export function isLinkedRequirement(task: Pick<Task, 'kind' | 'parentId' | 'requirementKey'>): boolean {
  return kindOf(task) !== 'US' || !!task.parentId || !!task.requirementKey
}

export function isExecutionTask(task: Pick<Task, 'kind'>): boolean {
  return isExecutionKind(kindOf(task))
}

/** 历史 Gitea 来源任务与平台管理任务的所有权模式。 */
export function sourceMode(
  task: Pick<Task, 'legacySource' | 'gitea' | 'externalIssue' | 'kind'>,
): SourceMode {
  if (task.legacySource === true) return 'legacy'
  if (task.legacySource === false) return 'platform'
  // 未显式标注：有 Gitea 快照、没有出站映射、也没有显式 kind 的历史任务按 legacy 处理。
  if (!task.kind && task.gitea && !task.externalIssue) return 'legacy'
  return 'platform'
}

export function isPlatformManaged(
  task: Pick<Task, 'legacySource' | 'gitea' | 'externalIssue' | 'kind'>,
): boolean {
  return sourceMode(task) === 'platform'
}

/**
 * 验收标准：平台任务只认本地字段；历史 Gitea 来源任务允许回退到源快照。
 * 平台任务出站后不能再用远端旧副本让 DoR 误通过。
 */
export function effectiveAcceptance(
  task: Pick<Task, 'acceptanceCriteria' | 'gitea' | 'legacySource' | 'externalIssue' | 'kind'>,
): string {
  const local = task.acceptanceCriteria?.trim() || ''
  if (local) return local
  return sourceMode(task) === 'legacy' ? task.gitea?.acceptanceCriteria?.trim() || '' : ''
}

export type RequirementGate = 'rr-decision' | 'ir-dor' | 'us-ready'

export interface ReadinessResult {
  gate: RequirementGate
  /** 缺失字段的稳定 key，便于 UI 与测试判断。 */
  missing: string[]
  /** 面向用户的缺失项文案。 */
  labels: string[]
  /** 不阻塞流转、但建议补齐的质量项。 */
  warnings: string[]
}

const US_DOR_LABELS: Record<string, string> = {
  design: '需求设计',
  workload: '有效工作量（人天 > 0）',
  acceptance: '验收标准',
  review: '评审通过或有原因的豁免',
}

function hasText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function reviewReady(task: Pick<Task, 'reviewStatus' | 'reviewNote'>): boolean {
  return task.reviewStatus === 'passed' || (task.reviewStatus === 'waived' && hasText(task.reviewNote))
}

/** 三道需求门禁：RR 决策、IR DoR、US 就绪。 */
export function readinessFor(
  task: Pick<
    Task,
    | 'kind'
    | 'requirementKey'
    | 'design'
    | 'workload'
    | 'acceptanceCriteria'
    | 'reviewStatus'
    | 'reviewNote'
    | 'gitea'
    | 'externalIssue'
    | 'legacySource'
    | 'decision'
    | 'iteration'
    | 'storyRole'
    | 'storyActivity'
    | 'storyValue'
    | 'parentId'
    | 'linkageVersion'
    | 'executionMode'
    | 'fastUsAdmission'
  >,
): ReadinessResult {
  const kind = kindOf(task as Pick<Task, 'kind'>)
  const missing: string[] = []
  const labels: string[] = []
  const warnings: string[] = []

  if (kind === 'RR') {
    if (task.decision !== 'accepted') {
      missing.push('decision')
      labels.push('RR 已接纳')
    }
    if (!hasText(task.design) && !hasText(task.acceptanceCriteria)) {
      warnings.push('建议补充背景/期望结论')
    }
    return { gate: 'rr-decision', missing, labels, warnings }
  }

  if (kind === 'IR') {
    if (!hasText(task.design)) {
      missing.push('design')
      labels.push(US_DOR_LABELS.design)
    }
    if (!Number.isFinite(task.workload) || task.workload <= 0) {
      missing.push('workload')
      labels.push(US_DOR_LABELS.workload)
    }
    if (!effectiveAcceptance(task)) {
      missing.push('acceptance')
      labels.push(US_DOR_LABELS.acceptance)
    }
    if (!reviewReady(task)) {
      missing.push('review')
      labels.push(US_DOR_LABELS.review)
    }
    if (!hasText(task.iteration)) {
      missing.push('iteration')
      labels.push('目标版本')
    }
    return { gate: 'ir-dor', missing, labels, warnings }
  }

  // US：延续现有四项 DoR，保证历史任务可用；INVEST/上级作为质量提醒。
  if (!hasText(task.design)) {
    missing.push('design')
    labels.push(US_DOR_LABELS.design)
  }
  if (!Number.isFinite(task.workload) || task.workload <= 0) {
    missing.push('workload')
    labels.push(US_DOR_LABELS.workload)
  }
  if (!effectiveAcceptance(task)) {
    missing.push('acceptance')
    labels.push(US_DOR_LABELS.acceptance)
  }
  if (!reviewReady(task)) {
    missing.push('review')
    labels.push(US_DOR_LABELS.review)
  }
  // 平台新建的 US（有平台编号）必须挂到 IR；历史任务没有编号，不追补。
  const fastAdmitted = task.linkageVersion === 'linked-native-v1' && task.executionMode === 'native' && !!task.fastUsAdmission?.actor && task.fastUsAdmission.revoked !== true
  if (task.requirementKey && !hasText(task.parentId) && !fastAdmitted) {
    missing.push('parent')
    labels.push('上级 IR')
  }
  if (!hasText(task.storyRole) || !hasText(task.storyActivity) || !hasText(task.storyValue)) {
    warnings.push('建议补齐角色/活动/价值（INVEST）')
  }
  return { gate: 'us-ready', missing, labels, warnings }
}

export function readinessReady(task: Parameters<typeof readinessFor>[0]): boolean {
  return readinessFor(task).missing.length === 0
}

/** 新号 KINDYYYYMM0001；旧号参与同一月份的序列，不重编号。 */
export function nextRequirementKey(
  tasks: Pick<Task, 'requirementKey'>[],
  kind: RequirementKind,
  now = new Date(),
  counters: Record<string, number> = {},
): string {
  return nextWorkItemKey(tasks.map(task => task.requirementKey), kind, now, counters)
}

/** BUG 与需求采用同一新编号规则，兼容旧序列。 */
export function nextBugKey(bugs: Pick<{ bugKey?: string }, 'bugKey'>[], now = new Date(), counters: Record<string, number> = {}): string {
  return nextWorkItemKey(bugs.map(bug => bug.bugKey), 'BUG', now, counters)
}

/** US 的需求状态由执行阶段派生，避免状态与阶段双写。 */
export function stageToRequirementStatus(
  task: Pick<Task, 'kind' | 'stageId'> & Partial<Pick<Task, 'deliveryStatus'>>,
  stages: Stage[],
): string {
  if (task.deliveryStatus && ['await-release', 'rolled-back', 'release-partial'].includes(task.deliveryStatus)) return task.deliveryStatus
  const stage = stages.find((s) => s.id === task.stageId)
  if (!stage || stage.isPool) return 'initial'
  if (stage.isDone) return 'done'
  if (/测试|验收|待发布/.test(stage.name)) return 'testing'
  if (/开发|修复/.test(stage.name)) return 'developing'
  if (/承诺|计划|规划/.test(stage.name)) return 'ready'
  return 'ready'
}

const DONE_STATUSES = new Set(['done', 'closed'])

/** 父项状态派生：US → IR，IR → RR。父项不手工改完成态。 */
export function deriveParentStatus(
  kind: RequirementKind,
  childStatuses: string[],
): string | undefined {
  childStatuses = childStatuses.map(status => ['await-release', 'rolled-back', 'release-partial'].includes(status) ? 'testing' : status)
  if (childStatuses.length === 0) return undefined
  const allDone = childStatuses.every((s) => DONE_STATUSES.has(s))
  if (kind === 'IR') {
    if (allDone) return 'done'
    if (childStatuses.some((s) => s === 'developing' || s === 'fixing')) return 'developing'
    if (childStatuses.some((s) => s === 'testing')) return 'testing'
    if (childStatuses.some((s) => s === 'ready')) return 'analyzing'
    return 'initial'
  }
  if (kind === 'RR') {
    if (allDone) return 'accepting'
    if (childStatuses.some((s) => DONE_STATUSES.has(s))) return 'delivering'
    if (childStatuses.some((s) => s === 'developing' || s === 'testing' || s === 'fixing')) return 'implementing'
    if (childStatuses.some((s) => s === 'ready' || s === 'planning')) return 'planning'
    return 'analyzing'
  }
  return undefined
}

export function statusLabel(kind: RequirementKind, status: string | null | undefined): string {
  if (!status) return '—'
  return STATUS_META[kind]?.[status] ?? status
}

/** 与 scripts/lib/gitea-marker.mjs 保持一致的隐藏标记；用于采纳外部 Issue 时回写。 */
export function outboundMarker(teamId: number, platformId: string): string {
  if (!Number.isSafeInteger(teamId) || teamId <= 0) throw new Error('无效团队 id')
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(String(platformId ?? ''))) throw new Error('无效平台编号')
  return `<!-- qedawork:${teamId}:${platformId} -->`
}
