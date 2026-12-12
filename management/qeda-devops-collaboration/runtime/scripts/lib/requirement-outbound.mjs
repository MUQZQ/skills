import { createHash } from 'node:crypto'
import { fail, positiveInteger, sameRepository, issueUrlMatches } from './gitea-sync-common.mjs'
import { markerFor, readMarker, stripMarkers } from './gitea-marker.mjs'
import { KIND_META, kindOf, readinessFor } from '../../app/src/lib/requirementModel.ts'

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function requirePlatformId(task) {
  const key = String(task?.requirementKey ?? '').trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(key)) fail('MISSING_REQUIREMENT_KEY')
  return key
}

export function outboundIssueTitle(task) {
  const title = String(task?.title ?? '').trim()
  if (!title) fail('EMPTY_REQUIREMENT_TITLE')
  return title
}

/** Issue 正文：可见来源行 + 隐藏 marker + 验收标准标题（供入站解析 round-trip）。 */
export function outboundIssueBody(task, teamId, { parentLabel } = {}) {
  const kind = kindOf(task)
  if (kind !== 'US') fail('INVALID_OUTBOUND_KIND')
  const key = requirePlatformId(task)
  const lines = [
    markerFor(teamId, key),
    `> 来源：QEDAWork 团队 ${teamId} · ${KIND_META[kind].label} · ${key}`,
    `> 优先级：${task.priority ?? 'P2'}`,
  ]
  if (parentLabel) lines.push(`> 上级：${parentLabel}`)
  lines.push('')
  lines.push('## 需求描述')
  lines.push('')
  lines.push(String(task.design ?? '').trim() || '（未填写）')
  lines.push('')
  if (task.storyRole || task.storyActivity || task.storyValue) {
    lines.push('## 用户故事')
    lines.push('')
    lines.push(`- 角色：${task.storyRole ?? '未填写'}`)
    lines.push(`- 活动：${task.storyActivity ?? '未填写'}`)
    lines.push(`- 价值：${task.storyValue ?? '未填写'}`)
    lines.push('')
  }
  lines.push('## 验收标准')
  lines.push('')
  lines.push(String(task.acceptanceCriteria ?? '').trim() || '（未填写）')
  return `${lines.join('\n').trim()}\n`
}

export function outboundPayload(task, teamId, options = {}) {
  const title = outboundIssueTitle(task)
  const body = outboundIssueBody(task, teamId, options)
  // marker 不参与哈希；否则出站后每次对账都会误判为“远端已改”。
  return {
    title,
    body,
    hash: sha256(JSON.stringify({ title, body: stripMarkers(body).trim() })),
  }
}

/** 远端需求字段哈希；marker 不参与比较。 */
export function remoteIssueHash(issue) {
  const title = String(issue?.title ?? '').trim()
  const body = stripMarkers(issue?.body ?? '').trim()
  return sha256(JSON.stringify({ title, body }))
}

/** 只选平台管理、已就绪的 US；RR/IR 不出站，BUG 由 Gitea 仓库 Issue 直接承载。 */
export function selectOutboundCandidates(tasks, stages) {
  if (!Array.isArray(tasks)) fail('INVALID_TEAM_TASKS')
  const poolId = Array.isArray(stages) ? stages.find((stage) => stage?.isPool)?.id : undefined
  return tasks.filter((task) => {
    if (!task || task.legacySource === true || task.workflowCancelled === true) return false
    if (kindOf(task) !== 'US') return false
    if (!task.requirementKey) return false
    if (task.externalIssue?.status === 'conflict') return false
    if (poolId && task.stageId === poolId) return false
    return readinessFor(task).missing.length === 0
  })
}

/** 远端 Issue 索引：id/number 用于本地映射，marker 用于首次对账。 */
export function indexRemoteIssues(issues) {
  const byId = new Map()
  const byNumber = new Map()
  const byMarker = new Map()
  const byPlatformId = new Map()
  for (const issue of Array.isArray(issues) ? issues : []) {
    if (!positiveInteger(issue?.id) || !positiveInteger(issue?.number)) continue
    byId.set(issue.id, issue)
    byNumber.set(issue.number, issue)
    let marker
    try {
      marker = readMarker(issue.body)
    } catch (error) {
      if (error?.code === 'MARKER_DUPLICATE') throw error
      continue
    }
    if (!marker) continue
    const key = `${marker.teamId}:${marker.platformId}`
    const list = byMarker.get(key) ?? []
    list.push(issue)
    byMarker.set(key, list)
    const platformList = byPlatformId.get(marker.platformId) ?? []
    platformList.push(issue)
    byPlatformId.set(marker.platformId, platformList)
  }
  return { byId, byNumber, byMarker, byPlatformId }
}

export function findRemoteIssue(task, teamId, index, ref) {
  const local = task.externalIssue
  const key = requirePlatformId(task)
  const markerList = index.byMarker.get(`${teamId}:${key}`) ?? []
  if (markerList.length > 1) fail('MARKER_DUPLICATE')
  if (local && positiveInteger(local.issueId)) {
    if (ref && (local.instanceUrl !== ref.instanceUrl || !sameRepository(local.repository, ref.repository)
      || (positiveInteger(local.repositoryId) && local.repositoryId !== ref.repositoryId)
      || !issueUrlMatches(local.url, ref, local.number))) return { error: 'MAPPING_OTHER_REPOSITORY' }
    const remote = index.byId.get(local.issueId)
    if (!remote) return { error: 'REMOTE_ISSUE_MISSING' }
    const remoteMarker = readMarker(remote.body)
    if (remoteMarker && (remoteMarker.teamId !== teamId || remoteMarker.platformId !== key)) return { error: 'MARKER_CONFLICT' }
    if (markerList.length === 1 && markerList[0].id !== remote.id) return { error: 'MARKER_CONFLICT' }
    return { issue: remote }
  }
  if (markerList.length === 1) {
    const marker = readMarker(markerList[0].body)
    if (!marker || marker.teamId !== teamId) return { error: 'MARKER_OTHER_TEAM' }
    return { issue: markerList[0] }
  }
  return { issue: null }
}

/** 单条任务出站决策；不做 IO，便于测试与预检。 */
export function planTaskOutbound(task, remoteIssue, { teamId, parentLabel } = {}) {
  const payload = outboundPayload(task, teamId, { parentLabel })
  if (!remoteIssue) return { taskId: task.id, action: 'create', payload, remoteIssue: null }
  if (remoteIssue.state === 'closed'||task.externalIssue?.projectionMode==='reference'){
    const hash=remoteIssueHash(remoteIssue),action=task.externalIssue?.lastProjectedHash===hash?'noop':'bind'
    return {taskId:task.id,action,reason:remoteIssue.state==='closed'?'REMOTE_ISSUE_CLOSED':'REFERENCE_ONLY',payload:{...payload,hash},remoteIssue}
  }
  const last = task.externalIssue?.lastProjectedHash
  const remote = remoteIssueHash(remoteIssue)
  if (!last) return remote === payload.hash
    ? { taskId: task.id, action: 'bind', payload, remoteIssue }
    : { taskId: task.id, action: 'conflict', reason: 'INITIAL_BINDING_DIFFERS', payload, remoteIssue }
  if (remote !== last) {
    return {
      taskId: task.id,
      action: 'conflict',
      reason: payload.hash !== last ? 'LOCAL_AND_REMOTE_CHANGED' : 'REMOTE_CHANGED',
      payload,
      remoteIssue,
    }
  }
  if (payload.hash !== last) return { taskId: task.id, action: 'update', reason: 'LOCAL_CHANGED', payload, remoteIssue }
  return { taskId: task.id, action: 'noop', payload, remoteIssue }
}

export function planOutbound({ tasks, stages, teamId, issues, parentLabelFor, ref }) {
  const index = indexRemoteIssues(issues)
  const candidates = selectOutboundCandidates(tasks, stages)
  const plans = candidates.map((task) => {
    const found = findRemoteIssue(task, teamId, index, ref)
    if (found.error) {
      return {
        taskId: task.id,
        action: 'conflict',
        reason: found.error,
        payload: null,
        remoteIssue: null,
      }
    }
    return planTaskOutbound(task, found.issue, {
      teamId,
      parentLabel: parentLabelFor ? parentLabelFor(task) : undefined,
    })
  })
  return {
    candidates,
    plans,
    creates: plans.filter((plan) => plan.action === 'create'),
    binds: plans.filter((plan) => plan.action === 'bind'),
    updates: plans.filter((plan) => plan.action === 'update'),
    conflicts: plans.filter((plan) => plan.action === 'conflict'),
    skips: plans.filter((plan) => plan.action === 'skip'),
    noops: plans.filter((plan) => plan.action === 'noop'),
  }
}

/** 远端 Issue → 平台 externalIssue 映射。 */
export function externalIssueRef(issue, ref, teamId, task, hash, now = new Date().toISOString()) {
  return {
    instanceUrl: ref.instanceUrl,
    repository: ref.repository,
    repositoryId: ref.repositoryId,
    issueId: issue.id,
    number: issue.number,
    url: issue.html_url,
    marker: markerFor(teamId, requirePlatformId(task)),
    status: 'synced',
    lastPushedAt: now,
    lastProjectedHash: hash,
    remoteUpdatedAt: issue.updated_at,
    ...(task.externalIssue?.projectionMode==='reference'?{projectionMode:'reference'}:{}),
  }
}
