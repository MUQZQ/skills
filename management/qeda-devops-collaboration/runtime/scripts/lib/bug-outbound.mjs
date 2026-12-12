/** 平台 BUG → Gitea Issue 出站：只处理平台登记（origin=platform）的 BUG 单。 */
import { sourceKey, fail, issueUrlMatches, sameRepository } from './gitea-sync-common.mjs'
import { markerFor, readMarker } from './gitea-marker.mjs'
import {parseWorkItemKey,workItemKindMatches} from '../../integrations/business-key.mjs'

function labelsOf(issue) {
  if (!Array.isArray(issue?.labels)) return []
  return [...new Set(issue.labels
    .map((label) => typeof label === 'string' ? label : label?.name)
    .filter((label) => typeof label === 'string' && label.trim())
    .map((label) => label.trim()))]
}

export function bugOutboundBody(bug, teamId) {
  const key = String(bug?.bugKey ?? '').trim()
  if (parseWorkItemKey(key)?.kind!=='BUG') throw new Error('MISSING_BUG_KEY')
  const lines = [
    markerFor(teamId, key),
    `> 来源：QEDAWork 团队 ${teamId} · BUG · ${key}`,
    `> 严重度：${bug.severity ?? 'P2'}`,
  ]
  if (bug.iteration) lines.push(`> 目标迭代：${bug.iteration}`)
  if (bug.foundInVersion) lines.push(`> 发现版本：${bug.foundInVersion}`)
  if (bug.fixedInVersion) lines.push(`> 修复版本：${bug.fixedInVersion}`)
  lines.push('')
  lines.push('## 问题描述')
  lines.push('')
  lines.push(String(bug.note ?? '').trim() || '（未填写）')
  return `${lines.join('\n').trim()}\n`
}

/** 远端 Issue → BUG 单的来源事实与出站映射。 */
export function applyBugIssue(bug, issue, ref, teamId, now = new Date().toISOString()) {
  return {
    ...bug,
    sourceKey: sourceKey(ref, issue.id),
    instanceUrl: ref.instanceUrl,
    repository: ref.repository,
    repositoryId: ref.repositoryId,
    issueId: issue.id,
    number: issue.number,
    url: issue.html_url,
    title: String(issue.title ?? bug.title ?? '').trim() || bug.title,
    sourceState: issue.state === 'closed' ? 'closed' : 'open',
    labels: labelsOf(issue),
    updatedAt: typeof issue.updated_at === 'string' ? issue.updated_at : bug.updatedAt,
    syncedAt: now,
    externalIssue: {
      ...(bug.externalIssue ?? {}),
      instanceUrl: ref.instanceUrl,
      repository: ref.repository,
      ...(Number.isSafeInteger(ref.repositoryId) ? { repositoryId: ref.repositoryId } : {}),
      issueId: issue.id,
      number: issue.number,
      url: issue.html_url,
      marker: markerFor(teamId, bug.bugKey),
      status: 'synced',
      lastPushedAt: now,
      remoteUpdatedAt: typeof issue.updated_at === 'string' ? issue.updated_at : undefined,
    },
    origin: 'platform',
    status: bug.status,
  }
}

/**
 * 出站计划：平台登记、未关闭、尚无可用 Issue 映射的 BUG。
 * 已有 externalIssue 但远端找不到 → conflict，不重复建单。
 */
export function planBugOutbound({ bugs, issues, teamId, ref }) {
  const byId = new Map()
  const byMarker = new Map()
  for (const issue of Array.isArray(issues) ? issues : []) {
    if (!Number.isSafeInteger(issue?.id) || !Number.isSafeInteger(issue?.number)) continue
    byId.set(issue.id, issue)
    let marker
    marker = readMarker(issue.body)
    if (!marker || marker.teamId !== teamId) continue
    if (!workItemKindMatches(marker.platformId,'BUG')) continue
    if (byMarker.has(marker.platformId)) fail('MARKER_DUPLICATE')
    byMarker.set(marker.platformId, issue)
  }

  const plans = []
  for (const bug of Array.isArray(bugs) ? bugs : []) {
    if (!bug?.bugKey || bug.origin !== 'platform') continue
    if (bug.status === 'closed') continue
    const local = bug.externalIssue
    let remote = null
    if (local && Number.isSafeInteger(local.issueId)) {
      if (ref && (local.instanceUrl !== ref.instanceUrl || !sameRepository(local.repository, ref.repository)
        || (local.repositoryId && local.repositoryId !== ref.repositoryId)
        || !issueUrlMatches(local.url, ref, local.number))) {
        plans.push({ bug, action: 'conflict', reason: 'MAPPING_OTHER_REPOSITORY', remoteIssue: null })
        continue
      }
      remote = byId.get(local.issueId) ?? null
      if (!remote) {
        plans.push({ bug, action: 'conflict', reason: 'REMOTE_ISSUE_MISSING', remoteIssue: null })
        continue
      }
    } else {
      remote = byMarker.get(bug.bugKey) ?? null
    }
    if (remote) {
      const marker = readMarker(remote.body)
      if ((marker && (marker.teamId !== teamId || marker.platformId !== bug.bugKey))
        || (byMarker.has(bug.bugKey) && byMarker.get(bug.bugKey).id !== remote.id)) {
        plans.push({ bug, action: 'conflict', reason: 'MARKER_CONFLICT', remoteIssue: remote })
        continue
      }
      plans.push({ bug, action: 'bind', remoteIssue: remote })
      continue
    }
    plans.push({ bug, action: 'create', payload: { title: bug.title, body: bugOutboundBody(bug, teamId) } })
  }
  return {
    plans,
    creates: plans.filter((plan) => plan.action === 'create'),
    binds: plans.filter((plan) => plan.action === 'bind'),
    conflicts: plans.filter((plan) => plan.action === 'conflict'),
  }
}
