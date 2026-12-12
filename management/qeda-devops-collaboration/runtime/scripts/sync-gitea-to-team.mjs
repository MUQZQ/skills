#!/usr/bin/env node
/**
 * 服务端 Gitea → 团队沙盘 同步脚本：绕开浏览器 CORS，在任何有 Node 的机器/CI 上运行。
 *
 * 职责边界（2026-11 改造后）：
 *   - Gitea Issue 是来源事实：标题、正文、状态、标签、源指派人、更新时间只写入 task.gitea 快照。
 *   - 沙盘维护本地计划：阶段、进度、计划负责人、优先级、标签、工作量、设计、验收、评审、
 *     备注、迭代、特性、日期、排序、历史发布字段及未知扩展字段一律不由同步覆盖。
 *   - Issue 关闭/重开只更新来源状态；不自动把任务移到完成列，也不回退既有进度。
 *   - 新 issue 一律从需求池开始（P2 / 工作量 0 / 未评审），是否落管道由本地 DoR 决定。
 *   - 来源身份由「实例 + 仓库 + issueId」组成；旧 gitea-N 任务只有在 id 与 note 里的
 *     精确 Issue URL 同时验证通过时才补快照，绝不单凭编号猜测仓库。
 *
 * 分发模式（run-sync-gitea.cmd）：
 *   node sync-gitea-to-team.mjs --team-id 6 --exclude-matched-in 8 --adopt-from 8
 *   node sync-gitea-to-team.mjs --team-id 8 --only-matched --adopt-from 6
 *   --only-matched / --exclude-matched-in 会清理不属于本组的既有 gitea 任务，但只有在
 *   另一个团队「刚刚读取」的快照里能验证同一来源身份时才删除；否则保留并报告
 *   duplicate/uncertain。adopt-from 读取失败直接中止，不做清理。
 *
 * 用法：
 *   # 只看不写
 *   set QEDAWORK_API_KEY=xxx
 *   node scripts/sync-gitea-to-team.mjs --dry-run --team-id 6
 *
 *   # 真正写入（必须显式指定团队）
 *   node scripts/sync-gitea-to-team.mjs --team-id 6
 *
 * 可选参数：
 *   --team-id N            按团队 id 指定（优先于 --team）
 *   --team "团队名"        按团队名指定
 *   --url <gitea-url>      仓库地址，默认 QEDA/QEDAgent
 *   --only-matched         只同步本组成员负责/提报的 issue
 *   --exclude-matched-in N 这些 issue 由团队 N 认领时不在本组保留
 *   --adopt-from N         跨组迁入时从团队 N 收养原任务并保留本地进度/备注/工作量
 *   --remove-synced        撤销本团队内所有 gitea 同步任务（恢复同步前状态）
 *   --dry-run              只预览不写入
 *
 * 环境变量：
 *   QEDAWORK_SERVER_URL  默认 https://qedai.df2cloud.com
 *   QEDAWORK_API_KEY     必填（需为可读写团队的 owner/editor）
 *   GITEA_TOKEN          可选，私有仓库读取用；不会输出到日志或健康记录
 *
 * 同步健康度写入 team.data.syncHealth（kind=issues），记录最后尝试/成功、脱敏错误和
 * 新增/更新/迁入/安全移出计数。失败后只对「重新读取的团队」写健康错误，绝不重放旧计划。
 */
import {
  DEFAULT_GITEA_URL, planSync,
} from './gitea-lib.mjs'
import {
  emptyCounts, equal, fail, isMain, legacyMatches, mergeHealth, options,
  parseRepository, positiveInteger, sameRepository, sanitizedError, sourceBelongsTo, sourceKey, taskIdFor,
  teamNumber, validateIssue, validateTasks,
} from './lib/gitea-sync-common.mjs'
import { createGiteaSource, createPlatformApi } from './lib/gitea-sync-io.mjs'
import { readMarker } from './lib/gitea-marker.mjs'
import {workItemKindMatches} from '../integrations/business-key.mjs'
import { bindBugMarkerIssues } from './lib/bug-projection.mjs'
import {explicitBugVersions} from '../integrations/bug-versions.mjs'
import { readTeamRow } from './team-reader.mjs'
import { persistTeamData } from './team-writer.mjs'
import { enforceSyncAdmission } from './lib/sync-admission.mjs'

const SERVER = (process.env.QEDAWORK_SERVER_URL || 'https://qedai.df2cloud.com').replace(/\/+$/, '')
const KEY = process.env.QEDAWORK_API_KEY || ''
const ACCEPTANCE_LIMIT = 4000

const safeIso = (value) => {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : undefined
  const text = typeof value === 'string' ? value.trim() : ''
  return text && Number.isFinite(Date.parse(text)) ? text : undefined
}

function issueLabels(issue) {
  const seen = new Set()
  const labels = []
  for (const label of Array.isArray(issue.labels) ? issue.labels : []) {
    const name = typeof label === 'string'
      ? label.trim()
      : (typeof label?.name === 'string' ? label.name.trim() : '')
    if (!name || seen.has(name)) continue
    seen.add(name)
    labels.push(name)
  }
  return labels
}

function issueAssignees(issue) {
  const seen = new Set()
  const assignees = []
  for (const user of Array.isArray(issue.assignees) ? issue.assignees : []) {
    const login = typeof user?.login === 'string' ? user.login.trim() : ''
    if (!login || seen.has(login)) continue
    seen.add(login)
    const name = [user.full_name, user.name].find((value) => typeof value === 'string' && value.trim())?.trim() ?? ''
    assignees.push(name ? { login, name } : { login })
  }
  return assignees
}

const ACCEPTANCE_LABEL = '(?:验收标准|验收条件|验收清单|acceptance criteria)(?:\\s*[（(][^）)]*[）)])?'
const ACCEPTANCE_HEADING = new RegExp(`^(#{1,6})\\s*${ACCEPTANCE_LABEL}\\s*[：:]?\\s*$`, 'i')
const ACCEPTANCE_BOLD = new RegExp(`^\\*\\*\\s*${ACCEPTANCE_LABEL}\\s*[：:]?\\s*\\*\\*\\s*[：:]?\\s*$`, 'i')

/** Gitea Issue 模板里的「验收标准」段落只做投影；沙盘不把它当作评审通过。 */
export function extractAcceptanceCriteria(body) {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    const markdown = ACCEPTANCE_HEADING.exec(trimmed)
    const bold = !markdown && ACCEPTANCE_BOLD.test(trimmed)
    if (!markdown && !bold) continue
    const level = markdown ? markdown[1].length : 7
    const content = []
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j].trim()
      const heading = ACCEPTANCE_HEADING.exec(next)
      if (heading && heading[1].length <= level) break
      if (bold && (/^#{1,6}\s+/.test(next) || ACCEPTANCE_BOLD.test(next))) break
      content.push(lines[j])
    }
    const text = content.join('\n').trim()
    if (text) return text.length > ACCEPTANCE_LIMIT ? `${text.slice(0, ACCEPTANCE_LIMIT)}…` : text
  }
  return ''
}

/** Validated issue + verified repository → immutable source snapshot. */
export function snapshotForIssue(ref, issue, now) {
  validateIssue(issue, ref)
  if (!ref || typeof ref.instanceUrl !== 'string' || typeof ref.repository !== 'string') fail('INVALID_REPOSITORY')
  const syncedAt = safeIso(now) ?? new Date().toISOString()
  const updatedAt = safeIso(issue.updated_at ?? issue.updatedAt)
  const acceptanceCriteria = extractAcceptanceCriteria(issue.body)
  return {
    sourceKey: sourceKey(ref, issue.id),
    instanceUrl: ref.instanceUrl,
    repository: ref.repository,
    ...(positiveInteger(ref.repositoryId) ? { repositoryId: ref.repositoryId } : {}),
    issueId: issue.id,
    number: issue.number,
    url: issue.html_url,
    title: issue.title,
    body: issue.body ?? '',
    state: issue.state,
    labels: issueLabels(issue),
    assignees: issueAssignees(issue),
    ...(updatedAt ? { updatedAt } : {}),
    syncedAt,
    ...(acceptanceCriteria ? { acceptanceCriteria } : {}),
  }
}

/**
 * Legacy gitea-N 不是来源证据。只有 verified repository + note 中所有 Issue URL
 * 都精确指向该仓库的同一编号时才返回编号。
 */
export function legacyTaskNumber(task, ref) {
  if (!task || task.gitea || !positiveInteger(ref?.repositoryId)) return null
  const match = /^gitea-(\d+)$/.exec(String(task.id ?? ''))
  if (!match) return null
  const number = Number(match[1])
  if (!positiveInteger(number)) return null
  return legacyMatches(task, { number }, ref) ? number : null
}

/** Verified source identity for cleanup comparison. Unverified tasks deliberately return null. */
export function taskSourceIdentity(task, ref) {
  if (task?.gitea && sourceBelongsTo(task, ref)) {
    return { sourceKey: task.gitea.sourceKey, number: task.gitea.number, issueId: task.gitea.issueId }
  }
  const number = legacyTaskNumber(task, ref)
  return number === null ? null : { legacyNumber: number, number }
}

/** sourceKey equality wins; a legacy id+URL verified against the same repo may match a snapshot number. */
export function sameSourceIdentity(left, right) {
  if (!left || !right) return false
  if (left.sourceKey && right.sourceKey) return left.sourceKey === right.sourceKey
  if (left.number !== right.number) return false
  return Boolean(left.legacyNumber || right.legacyNumber)
}

function externalIssueBelongsTo(task, ref) {
  const external = task?.externalIssue
  if (!external || !positiveInteger(external.issueId) || !positiveInteger(external.number)) return false
  if (external.instanceUrl !== ref.instanceUrl) return false
  if (positiveInteger(external.repositoryId) && positiveInteger(ref.repositoryId)) {
    return external.repositoryId === ref.repositoryId
  }
  return sameRepository(external.repository, ref.repository)
}

export function matchesExistingTask(task, issue, ref) {
  if (!task || !issue || typeof issue.number !== 'number') return false
  if (task.gitea) {
    return sourceBelongsTo(task, ref) &&
      task.gitea.issueId === issue.id &&
      task.gitea.number === issue.number
  }
  if (task.externalIssue && externalIssueBelongsTo(task, ref)) {
    return task.externalIssue.issueId === issue.id && task.externalIssue.number === issue.number
  }
  return legacyMatches(task, issue, ref)
}

function chooseCandidate(matches) {
  return [...matches].sort((a, b) => {
    const aSnapshot = a.gitea ? 0 : 1
    const bSnapshot = b.gitea ? 0 : 1
    if (aSnapshot !== bSnapshot) return aSnapshot - bSnapshot
    return String(a.id).localeCompare(String(b.id))
  })[0]
}

export function findExistingTask(issue, tasks, ref, adoptTasks = []) {
  const local = (Array.isArray(tasks) ? tasks : []).filter((task) => matchesExistingTask(task, issue, ref))
  if (local.length > 0) {
    const task = chooseCandidate(local)
    return { task, adopted: false, duplicateIds: local.filter((item) => item !== task).map((item) => item.id) }
  }
  const adopted = (Array.isArray(adoptTasks) ? adoptTasks : []).filter((task) => matchesExistingTask(task, issue, ref))
  const task = adopted.length > 0 ? chooseCandidate(adopted) : null
  return { task, adopted: Boolean(task), duplicateIds: task ? adopted.filter((item) => item !== task).map((item) => item.id) : [] }
}

/** Adopted tasks keep local state; only an invalid foreign stage id is remapped. */
export function mapAdoptedStage(task, sourceStages, stages) {
  const destination = (Array.isArray(stages) ? stages : []).filter((stage) => stage && typeof stage.id === 'string')
  if (destination.length === 0) return task.stageId
  if (destination.some((stage) => stage.id === task.stageId)) return task.stageId
  const source = (Array.isArray(sourceStages) ? sourceStages : []).find((stage) => stage?.id === task.stageId)
  if (source) {
    const byName = destination.find((stage) => stage.name === source.name)
    if (byName) return byName.id
  }
  const fallback = source?.isDone === true
    ? destination.find((stage) => stage.isDone) ?? destination[destination.length - 1]
    : destination.find((stage) => !stage.isDone) ?? destination[0]
  return fallback.id
}

/** New sourced tasks start in the requirement pool regardless of Gitea state/labels. */
export function newTaskForIssue(issue, ref, snapshot, stages) {
  const pool = (Array.isArray(stages) ? stages : []).find((stage) => stage?.isPool === true)
  if (!pool) fail('MISSING_POOL_STAGE')
  return {
    id: taskIdFor(ref, issue.id),
    title: issue.title,
    stageId: pool.id,
    assigneeId: null,
    priority: 'P2',
    tags: [],
    dueDate: null,
    progress: 0,
    workload: 0,
    design: '',
    acceptanceCriteria: '',
    reviewStatus: 'pending',
    note: '',
    createdAt: snapshot.syncedAt,
    iteration: null,
    featureId: null,
    gitea: snapshot,
  }
}

/**
 * Existing matched tasks only receive the source snapshot (+ adopted stage remap when the
 * foreign stage id cannot exist here). Closed/reopened issues never touch stage or progress.
 */
export function projectIssue({ issue, existing, adopted = false, ref, stages, sourceStages = [], now }) {
  if (!existing && issue.state === 'closed') return null
  const snapshot = snapshotForIssue(ref, issue, now)
  if (existing) {
    const task = { ...existing, gitea: snapshot }
    if (existing.externalIssue) {
      task.externalIssue = {
        ...existing.externalIssue,
        remoteUpdatedAt: safeIso(issue.updated_at) ?? existing.externalIssue.remoteUpdatedAt,
      }
    }
    if (adopted) {
      const stageId = mapAdoptedStage(existing, sourceStages, stages)
      if (stageId !== undefined && stageId !== task.stageId) task.stageId = stageId
    }
    return { issue, task, isNew: false, adopted, changed: !equal(withoutSyncStamp(existing), withoutSyncStamp(task)) }
  }
  const task = newTaskForIssue(issue, ref, snapshot, stages)
  return { issue, task, isNew: true, adopted: false, changed: true }
}

/** 去掉 gitea.syncedAt（每次同步都会变的时间戳），仅用于内容比较，不影响实际写入的数据 */
function withoutSyncStamp(task) {
  const snapshot = task?.gitea
  if (!snapshot || typeof snapshot !== 'object' || !('syncedAt' in snapshot)) return task
  const { syncedAt: _syncedAt, ...rest } = snapshot
  return { ...task, gitea: rest }
}

const BUG_LABEL_RE = /^(bug|defect|缺陷|故障)$/i
const BUG_TITLE_RE = /^\s*(?:(?:fix|bugfix|hotfix|bug)\b|\[(?:bug|defect|缺陷|故障)\]|修复)/i

/** BUG 识别：显式 bug 标签，或 fix/bugfix/hotfix/bug 前缀 / 修复 开头的标题。 */
export function isBugIssue(issue) {
  return issueLabels(issue).some((label) => BUG_LABEL_RE.test(label))
    || BUG_TITLE_RE.test(String(issue?.title ?? ''))
}

/** 平台 BUG 单：来源事实来自 Issue，状态/严重度/负责人由平台维护。 */
export function bugForIssue(issue, ref, at, versionChoices = []) {
  const labels = issueLabels(issue)
  const source = sourceKey(ref, issue.id)
  const severity = labels.map((label) => label.toUpperCase()).find((label) => /^P[0-3]$/.test(label)) ?? 'P2'
  return {
    id: `bug:${source}`,
    ...Object.fromEntries(Object.entries(explicitBugVersions(issue.body)).filter(([,version])=>versionChoices.some(v=>v.version===version))),
    sourceKey: source,
    instanceUrl: ref.instanceUrl,
    repository: ref.repository,
    repositoryId: ref.repositoryId,
    issueId: issue.id,
    number: issue.number,
    url: issue.html_url,
    title: String(issue.title ?? '').trim(),
    sourceState: issue.state === 'closed' ? 'closed' : 'open',
    reporterLogin: typeof issue.user?.login==='string'?issue.user.login:undefined,
    labels,
    severity,
    status: 'analysis',
    assigneeId: null,
    note: '',
    firstSeenAt: at,
    updatedAt: safeIso(issue.updated_at),
    syncedAt: at,
  }
}

/** 合并 BUG 单：更新来源事实，保留本地状态/严重度/负责人/备注；历史已关闭的 BUG 不新导入。 */
export function mergeBugs(existing, incoming) {
  const byKey = new Map()
  for (const item of Array.isArray(existing) ? existing : []) {
    if (item && typeof item.sourceKey === 'string' && item.sourceKey) byKey.set(item.sourceKey, item)
  }
  let created = 0
  let updated = 0
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const old = byKey.get(item.sourceKey)
    if (!old) {
      if (item.sourceState !== 'open') continue
      byKey.set(item.sourceKey, item)
      created += 1
      continue
    }
    const next = {
      ...old,
      instanceUrl: item.instanceUrl,
      repository: item.repository,
      repositoryId: item.repositoryId ?? old.repositoryId,
      issueId: item.issueId,
      number: item.number,
      url: item.url,
      title: item.title,
      sourceState: item.sourceState,
      reporterLogin: item.reporterLogin??old.reporterLogin,
      labels: item.labels,
      updatedAt: item.updatedAt,
      syncedAt: item.syncedAt,
      // 关闭/重开均只更新来源事实，业务验收状态由平台维护。
      status: old.status ?? item.status,
      severity: old.severity ?? item.severity,
      assigneeId: old.assigneeId ?? null,
      note: old.note ?? '',
      pullRequests: old.pullRequests ?? [],
      prNumbers: old.prNumbers ?? [],
      commitShas: old.commitShas ?? [],
      iteration: old.iteration ?? null,
      sourceTaskId: old.sourceTaskId,
      firstSeenAt: old.firstSeenAt ?? item.firstSeenAt,
    }
    byKey.set(item.sourceKey, next)
    if (!equal(old, next)) updated += 1
  }
  return {
    bugs: [...byKey.values()]
      .sort((a, b) => String(b.updatedAt ?? b.firstSeenAt).localeCompare(String(a.updatedAt ?? a.firstSeenAt)))
      .slice(0, 500),
    created,
    updated,
  }
}

/** 无平台标记的外部 Issue 只进待受理队列，不直接生成任务。 */
export function pendingIssueForIssue(issue, ref, at) {
  return {
    sourceKey: sourceKey(ref, issue.id),
    instanceUrl: ref.instanceUrl,
    repository: ref.repository,
    issueId: issue.id,
    number: issue.number,
    url: issue.html_url,
    title: issue.title,
    body: typeof issue.body === 'string' ? issue.body.slice(0, 4000) : undefined,
    state: issue.state === 'closed' ? 'closed' : 'open',
    labels: issueLabels(issue),
    author: typeof issue.user?.login === 'string' ? issue.user.login : undefined,
    updatedAt: safeIso(issue.updated_at),
    firstSeenAt: at,
    status: 'pending',
  }
}

/** 合并待受理队列：保留人工忽略状态，移除已经建立映射/任务的来源，按最新时间保留 100 条。 */
export function mergePendingIssues(existing, incoming, tasks, ref) {
  const byKey = new Map()
  for (const item of Array.isArray(existing) ? existing : []) {
    if (item && typeof item.sourceKey === 'string' && item.sourceKey) byKey.set(item.sourceKey, item)
  }
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const old = byKey.get(item.sourceKey)
    if (!old) {
      byKey.set(item.sourceKey, item)
      continue
    }
    byKey.set(item.sourceKey, {
      ...old,
      ...item,
      firstSeenAt: old.firstSeenAt ?? item.firstSeenAt,
      status: old.status === 'ignored' ? 'ignored' : old.status ?? 'pending',
    })
  }
  const managed = new Set()
  for (const task of Array.isArray(tasks) ? tasks : []) {
    if (task?.gitea?.sourceKey) managed.add(task.gitea.sourceKey)
    if (task?.externalIssue && externalIssueBelongsTo(task, ref)) {
      try { managed.add(sourceKey(ref, task.externalIssue.issueId)) } catch { /* ignore malformed mapping */ }
    }
  }
  return [...byKey.values()]
    .filter((item) => !managed.has(item.sourceKey))
    .sort((a, b) => String(b.updatedAt ?? b.firstSeenAt).localeCompare(String(a.updatedAt ?? a.firstSeenAt)))
    .slice(0, 100)
}

/** 已知 BUG 也必须接收关闭事实；不能只用任务数组筛选已关闭 Issue。 */
export function matchesExistingBug(bug, issue, ref) {
  return matchesExistingTask({ gitea: { ...bug, repositoryId: bug.repositoryId ?? ref.repositoryId } }, issue, ref)
    || matchesExistingTask({ externalIssue: bug.externalIssue }, issue, ref)
}
export function selectIssuesForSync(issues, tasks, bugs, ref, adoptTasks = []) {
  return issues.filter((issue) => issue.state === 'open'
    || [...tasks, ...adoptTasks].some((task) => matchesExistingTask(task, issue, ref))
    || (bugs ?? []).some((bug) => matchesExistingBug(bug, issue, ref)))
}

/**
 * Pure projection used by the CLI and by offline tests. Never mutates inputs.
 * - 有本团队 marker：绑定/更新已有任务的执行事实；找不到任务时留给出站对账。
 * - 有其他团队 marker：跳过并报告。
 * - 无 marker：只更新已匹配的历史/平台任务；新 open Issue 进待受理队列。
 */
export function buildProjection({ issues, tasks, existingBugs = [], adoptTasks = [], adoptStages = [], stages, ref, teamId, now, versionChoices = [] }) {
  if (!Array.isArray(issues) || !Array.isArray(tasks) || !Array.isArray(adoptTasks)) fail('INVALID_PROJECTION_INPUT')
  const at = safeIso(now) ?? new Date().toISOString()
  const localIds = new Set(tasks.map((task) => task.id))
  const entries = []
  const duplicates = []
  const pendingIssues = []
  const bugs = []
  const bugIssues = []
  const foreignMarkers = []
  const unboundMarkers = []
  for (const issue of issues) {
    const marker = readMarker(issue.body)
    if (marker && marker.teamId !== teamId) {
      foreignMarkers.push({ number: issue.number, teamId: marker.teamId })
      continue
    }
    const found = findExistingTask(issue, tasks, ref, adoptTasks)
    if (found.duplicateIds.length > 0) duplicates.push({ number: issue.number, taskIds: found.duplicateIds })
    let existing = found.task
    let adopted = found.adopted
    if (!existing && marker) {
      const byKey = tasks.filter((task) => task.requirementKey === marker.platformId)
      if (byKey.length > 1) fail('DUPLICATE_REQUIREMENT_KEY')
      if (byKey.length === 1) existing = byKey[0]
    }
    if (existing) {
      if (adopted && localIds.has(existing.id)) fail('TASK_ID_COLLISION')
      const entry = projectIssue({
        issue, existing, adopted, ref, stages, sourceStages: adoptStages, now: at,
      })
      if (entry) entries.push(entry)
      continue
    }
    if (marker) {
      // 出站已建单但平台回执尚未落盘：留给出站按 marker 对账，避免入站重复建任务。
      unboundMarkers.push({ number: issue.number, platformId: marker.platformId })
      continue
    }
    if (isBugIssue(issue) || existingBugs.some((bug) => matchesExistingBug(bug, issue, ref))) {
      bugs.push(bugForIssue(issue, ref, at, versionChoices))
      bugIssues.push({ number: issue.number, labels: issueLabels(issue), state: issue.state })
      continue
    }
    if (issue.state !== 'open') continue
    pendingIssues.push(pendingIssueForIssue(issue, ref, at))
  }
  return { entries, duplicates, pendingIssues, bugs, bugIssues, foreignMarkers, unboundMarkers }
}

/**
 * Distribution cleanup: remove a pre-existing gitea task only when the freshly read
 * destination snapshot contains the same verified source identity. Otherwise keep it.
 */
export function cleanupProjectedTasks({
  tasks, plannedTaskIds, destinationTasks = [], ref, enabled = false, hasDestination = false,
}) {
  const planned = plannedTaskIds instanceof Set ? plannedTaskIds : new Set(plannedTaskIds ?? [])
  const destinationIdentities = (Array.isArray(destinationTasks) ? destinationTasks : [])
    .map((task) => taskSourceIdentity(task, ref))
    .filter(Boolean)
  const kept = []
  const removed = []
  const uncertain = []
  for (const task of Array.isArray(tasks) ? tasks : []) {
    const giteaLike = String(task?.id ?? '').startsWith('gitea-') || Boolean(task?.gitea)
    if (!enabled || planned.has(task.id) || !giteaLike || isCanonicalBusinessTask(task)) {
      kept.push(task)
      continue
    }
    const identity = taskSourceIdentity(task, ref)
    const claimed = hasDestination && identity &&
      destinationIdentities.some((other) => sameSourceIdentity(identity, other))
    if (claimed) removed.push(task)
    else {
      uncertain.push(task)
      kept.push(task)
    }
  }
  return { tasks: kept, removed, uncertain }
}
export function isCanonicalBusinessTask(task){return task?.legacySource!==true&&workItemKindMatches(task?.requirementKey,'US')}
/** Gitea routing moves legacy mirrors; business ownership stays on its platform team. */
export function distributedIssueSelection(selected,allowedIds,local,other,ref){
  const owns=(data,issue)=>(data?.tasks??[]).some(t=>isCanonicalBusinessTask(t)&&matchesExistingTask(t,issue,ref))||(data?.bugs??[]).some(b=>matchesExistingBug(b,issue,ref))
  return selected.filter(issue=>owns(local,issue)||allowedIds.has(issue.id)&&!owns(other,issue))
}

export function projectionCounts(entries, movedOut = 0) {
  return {
    created: entries.filter((entry) => entry.isNew).length,
    updated: entries.filter((entry) => !entry.isNew && !entry.adopted && entry.changed).length,
    movedIn: entries.filter((entry) => entry.adopted).length,
    movedOut,
  }
}

async function persistHealthError(api, teamId, kind, ref, attemptedAt, error) {
  try {
    const fresh = await readTeamRow(api, teamId)
    if (!fresh || typeof fresh.data !== 'string') throw new Error('missing team data')
    const data = JSON.parse(fresh.data)
    validateTasks(data)
    const next = mergeHealth(data, { kind, ref, attemptedAt, counts: emptyCounts(), error })
    await persistTeamData(api, { ...fresh, id: teamId }, next)
    console.error(`同步健康度已记录错误（${kind}，${sanitizedError(error)}）`)
  } catch {
    console.error('health-not-persisted')
  }
}

function describeTeamList(list) {
  for (const team of list) console.log(`  [${team.id}] ${team.name}（owner: ${team.owner}）`)
}

async function main() {
  if (!KEY) throw new Error('缺少 QEDAWORK_API_KEY 环境变量')
  const parsed = options(process.argv.slice(2))
  const dryRun = parsed.flag('dry-run')
  const removeSynced = parsed.flag('remove-synced')
  const onlyMatched = parsed.flag('only-matched')
  const excludeIn = parsed.value('exclude-matched-in', undefined) === undefined
    ? undefined : teamNumber(parsed.value('exclude-matched-in'))
  const adoptFrom = parsed.value('adopt-from', undefined) === undefined
    ? undefined : teamNumber(parsed.value('adopt-from'))
  const teamName = parsed.value('team', undefined)
  const teamId = parsed.value('team-id', undefined) === undefined
    ? undefined : teamNumber(parsed.value('team-id'))
  const configured = parseRepository(parsed.value('url', DEFAULT_GITEA_URL))

  const api = createPlatformApi({ server: SERVER, key: KEY })

  const listResponse = await api('queries', 'teams.list', {})
  const list = Array.isArray(listResponse?.rows) ? listResponse.rows : []
  if (list.length === 0) { console.log('平台上还没有任何团队。'); return }
  let team
  if (teamId !== undefined) team = list.find((item) => item.id === teamId)
  else if (teamName !== undefined) team = list.find((item) => item.name === teamName)
  if (!team && (teamId !== undefined || teamName !== undefined)) {
    console.error(`找不到团队（${teamId ?? teamName}）。现有团队：`)
    describeTeamList(list)
    process.exitCode = 1
    return
  }
  if (!team) {
    console.log('未指定团队，以下为平台现有团队（用 --team "名称" 或 --team-id N 选择后重试）：')
    describeTeamList(list)
    return
  }
  if (excludeIn === team.id || adoptFrom === team.id) fail('INVALID_DISTRIBUTION')

  const attemptedAt = new Date().toISOString()
  let ref = configured
  try {
    const row = await readTeamRow(api, team.id)
    if (!row || typeof row.data !== 'string') throw new Error('teams.get 未返回数据')
    const sandbox = JSON.parse(row.data)
    validateTasks(sandbox)
    if (!Array.isArray(sandbox.stages) || !Array.isArray(sandbox.members)) fail('INVALID_TEAM_DATA')
    console.log(`团队 [${team.id}] ${team.name}：现有 ${sandbox.tasks.length} 个任务、${sandbox.members.length} 名成员`)

    if (removeSynced) {
      const kept = sandbox.tasks.filter((task) => !String(task.id).startsWith('gitea-'))
      const removed = sandbox.tasks.length - kept.length
      if (removed === 0) { console.log('没有需要撤销的 gitea 同步任务。'); return }
      if (dryRun) { console.log(`（dry-run）将撤销 ${removed} 个 gitea 同步任务，保留 ${kept.length} 个本地任务。`); return }
      await persistTeamData(api, { ...row, id: team.id }, { ...sandbox, tasks: kept })
      console.log(`✔ 已撤销 ${removed} 个 gitea 同步任务，团队恢复为 ${kept.length} 个本地任务。`)
      return
    }

    const source = createGiteaSource(configured, { token: process.env.GITEA_TOKEN || '' })
    ref = await source.repository()

    const crossTeams = new Map()
    async function readCrossTeam(id) {
      if (crossTeams.has(id)) return crossTeams.get(id)
      const crossRow = await readTeamRow(api, id)
      if (!crossRow || typeof crossRow.data !== 'string') fail('CROSS_TEAM_READ_FAILED')
      const data = JSON.parse(crossRow.data)
      validateTasks(data)
      if (!Array.isArray(data.stages) || !Array.isArray(data.members)) fail('INVALID_TEAM_DATA')
      const loaded = { row: crossRow, data }
      crossTeams.set(id, loaded)
      return loaded
    }

    const adoptData = adoptFrom === undefined ? null : (await readCrossTeam(adoptFrom)).data
    const excludeData = excludeIn === undefined ? null : (await readCrossTeam(excludeIn)).data
    const destination = excludeData ?? adoptData
    const adoptTasks = adoptData
      ? adoptData.tasks.filter((task) => !isCanonicalBusinessTask(task)&&(String(task.id).startsWith('gitea-') || taskSourceIdentity(task, ref)))
      : []
    const cleanupEnabled = onlyMatched || excludeIn !== undefined

    const allIssues = await source.issues()
    // Never import a closed issue that has no verified existing task in either team.
    const selected = selectIssuesForSync(allIssues, sandbox.tasks, sandbox.bugs, ref, adoptTasks)
    for (const issue of selected) validateIssue(issue, ref)
    const openCount = allIssues.filter((issue) => issue.state === 'open').length
    const closedCount = selected.length - openCount
    console.log(`Gitea ${ref.repository}：open ${openCount} 个，另有 ${closedCount} 个已同步的 issue 已关闭`)

    // planSync remains the authority for pinyin/member matching (distribution filters).
    // Its merged local fields are intentionally discarded below; only matchedId/issue are used.
    const plan = await planSync(
      selected, sandbox.tasks, sandbox.stages, sandbox.members,
      sandbox.iteration?.name ?? null, adoptTasks, undefined,
    )
    let allowedPlan = plan
    if (onlyMatched) allowedPlan = allowedPlan.filter((entry) => entry.matchedId !== null)
    if (excludeData) {
      const otherPlan = await planSync(
        selected, [], excludeData.stages, excludeData.members, undefined, undefined, undefined,
      )
      const claimed = new Set(
        otherPlan.filter((entry) => entry.task.assigneeId).map((entry) => entry.issue.id),
      )
      allowedPlan = allowedPlan.filter((entry) => !claimed.has(entry.issue.id))
      console.log(`分发：团队 [${excludeIn}] 认领 ${claimed.size} 个，本组承接其余 ${allowedPlan.length} 个`)
    } else if (cleanupEnabled && !destination) {
      console.log('分发：未提供 adopt-from/exclude-matched-in，无法验证目标团队承接；本次不删除既有 gitea 任务。')
    }
    const allowedIds = new Set(allowedPlan.map((entry) => entry.issue.id))
    const issuesToProject = distributedIssueSelection(selected,allowedIds,sandbox,destination,ref)
    const bugBinding = bindBugMarkerIssues({
      bugs: sandbox.bugs,
      issues: issuesToProject,
      ref,
      teamId: team.id,
      now: attemptedAt,
    })
    const issuesForProjection = issuesToProject.filter((issue) => !bugBinding.handled.has(issue.id))

    const { entries, duplicates, pendingIssues, bugs, bugIssues, foreignMarkers, unboundMarkers } = buildProjection({
      versionChoices: issuesForProjection.some(i=>Object.keys(explicitBugVersions(i.body)).length)?(await api('queries','workflow.bugVersions',{teamId:team.id})).rows??[]:[],
      issues: issuesForProjection,
      tasks: sandbox.tasks,
      existingBugs: bugBinding.bugs,
      adoptTasks,
      adoptStages: adoptData?.stages ?? [],
      stages: sandbox.stages,
      ref,
      teamId: team.id,
      now: attemptedAt,
    })
    for (const duplicate of duplicates) {
      console.error(`重复来源：issue #${duplicate.number} 同时匹配任务 ${duplicate.taskIds.join(', ')}；保留未删除。`)
    }

    const sandboxIds = new Set(sandbox.tasks.map((task) => task.id))
    const projectedById = new Map(
      entries.filter((entry) => !entry.isNew).map((entry) => [entry.task.id, entry.task]),
    )
    let finalTasks = sandbox.tasks.map((task) => projectedById.get(task.id) ?? task)
    const adoptedTasks = entries
      .filter((entry) => !entry.isNew && !sandboxIds.has(entry.task.id))
      .map((entry) => entry.task)
    const newTasks = entries.filter((entry) => entry.isNew).map((entry) => entry.task)

    const cleanup = cleanupProjectedTasks({
      tasks: finalTasks,
      plannedTaskIds: new Set(entries.filter((entry) => !entry.isNew).map((entry) => entry.task.id)),
      destinationTasks: destination?.tasks ?? [],
      ref,
      enabled: cleanupEnabled,
      hasDestination: Boolean(destination),
    })
    finalTasks = [...cleanup.tasks, ...adoptedTasks, ...newTasks]
    finalTasks = enforceSyncAdmission(sandbox, finalTasks)
    validateTasks({ tasks: finalTasks })
    const bugMerge = mergeBugs(bugBinding.bugs, bugs)
    const bugKeys = new Set(bugMerge.bugs.map((bug) => bug.sourceKey))
    const nextPending = mergePendingIssues(sandbox.pendingIssues, pendingIssues, finalTasks, ref)
      .filter((item) => !bugKeys.has(item.sourceKey))

    const counts = { ...projectionCounts(entries, cleanup.removed.length), pending: pendingIssues.length }
    const fresh = entries.filter((entry) => entry.isNew)
    const migrated = entries.filter((entry) => entry.adopted)
    const changed = entries.filter((entry) => !entry.isNew && !entry.adopted && entry.changed)
    const untouched = entries.filter((entry) => !entry.isNew && !entry.adopted && !entry.changed)

    for (const entry of fresh) console.log(`  新增  #${entry.issue.number} ${entry.issue.title}`)
    for (const entry of migrated) console.log(`  迁入  #${entry.issue.number} ${entry.issue.title}（自团队 ${adoptFrom}，保留本地进度/备注）`)
    for (const entry of changed) console.log(`  更新  #${entry.issue.number} ${entry.issue.title}`)
    if (cleanup.removed.length > 0) console.log(`  移出  ${cleanup.removed.length} 个（目标团队快照已承接同一来源）`)
    if (cleanup.uncertain.length > 0) {
      const ids = cleanup.uncertain.slice(0, 5).map((task) => task.id).join(', ')
      console.log(`  保留  ${cleanup.uncertain.length} 个既有 gitea 任务（重复/不确定，未删除）：${ids}${cleanup.uncertain.length > 5 ? ' …' : ''}`)
    }
    if (pendingIssues.length > 0) {
      console.log(`  待受理  ${pendingIssues.length} 个无平台标记的外部 Issue（仅入队列，未建任务）`)
    }
    if (bugIssues.length > 0) {
      console.log(`  BUG 单  ${bugIssues.length} 个可识别 Issue（新建 ${bugMerge.created}，更新 ${bugMerge.updated}）`)
    }
    if (foreignMarkers.length > 0) {
      console.log(`  跳过  ${foreignMarkers.length} 个属于其他团队的 marker Issue（未建任务）`)
    }
    if (unboundMarkers.length > 0) {
      console.log(`  待对账  ${unboundMarkers.length} 个本团队 marker Issue（平台尚无对应任务，留给出站绑定）`)
    }
    if (bugBinding.unbound.length > 0) {
      console.log(`  待对账  ${bugBinding.unbound.length} 个 BUG marker Issue（平台尚无对应 BUG 单，留给出站）`)
    }
    console.log(`合计：更新 ${counts.updated}，迁入 ${counts.movedIn}，无变化 ${untouched.length}，安全移出 ${counts.movedOut}，待受理 ${counts.pending}`)

    const nextData = mergeHealth(
      { ...sandbox, tasks: finalTasks, pendingIssues: nextPending, bugs: bugMerge.bugs },
      { kind: 'issues', ref, attemptedAt, counts },
    )
    const tasksChanged = !equal(sandbox.tasks, finalTasks)
      || !equal(sandbox.pendingIssues ?? [], nextPending)
      || !equal(sandbox.bugs ?? [], bugMerge.bugs)
    const healthChanged = !equal(sandbox.syncHealth ?? [], nextData.syncHealth)
    if (dryRun) {
      console.log('健康度计数（dry-run）：' + JSON.stringify(counts))
      console.log('（dry-run）未写入。去掉 --dry-run 后执行写入。')
      return
    }
    if (!tasksChanged && !healthChanged) {
      console.log('无需同步。')
      return
    }
    await persistTeamData(api, { ...row, id: team.id }, nextData)
    console.log(`✔ 已写回团队 [${team.id}] ${team.name}：更新 ${counts.updated}，迁入 ${counts.movedIn}，安全移出 ${counts.movedOut}，待受理 ${counts.pending}。`)
    if (healthChanged) console.log('同步健康度已更新。')
  } catch (error) {
    if (!dryRun) await persistHealthError(api, team.id, 'issues', ref, attemptedAt, error)
    throw error
  }
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error)
    process.exitCode = 1
  })
}
