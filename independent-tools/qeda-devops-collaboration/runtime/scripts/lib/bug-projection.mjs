/** BUG 单 ↔ Gitea Issue 的入站绑定：按 Issue marker 找到平台 BUG 单并更新来源/出站映射。 */
import { sourceKey } from './gitea-sync-common.mjs'
import { markerFor, readMarker } from './gitea-marker.mjs'
import {workItemKindMatches} from '../../integrations/business-key.mjs'

function labelsOf(issue) {
  if (!Array.isArray(issue?.labels)) return []
  return [...new Set(issue.labels
    .map((label) => typeof label === 'string' ? label : label?.name)
    .filter((label) => typeof label === 'string' && label.trim())
    .map((label) => label.trim()))]
}

/**
 * 只处理 marker 平台 ID 为 BUG-... 的 Issue：
 * - 找到平台 BUG 单 → 更新来源事实/externalIssue，保留业务验收状态。
 * - 找不到 → 记入 unbound，留给 BUG 出站按 marker 对账。
 * 返回的 handled 是已绑定 Issue id，调用方应把它们从任务投影里排除。
 */
export function bindBugMarkerIssues({ bugs, issues, ref, teamId, now = new Date().toISOString() }) {
  const nextBugs = (Array.isArray(bugs) ? bugs : []).map((bug) => ({ ...bug }))
  const byKey = new Map(
    nextBugs
      .filter((bug) => typeof bug.bugKey === 'string' && bug.bugKey)
      .map((bug) => [bug.bugKey, bug]),
  )
  const handled = new Set()
  const unbound = []
  for (const issue of Array.isArray(issues) ? issues : []) {
    let marker
    try {
      marker = readMarker(issue?.body)
    } catch {
      continue
    }
    if (!marker || marker.teamId !== teamId) continue
    const platformId = String(marker.platformId ?? '')
    if (!workItemKindMatches(platformId,'BUG')) continue
    const bug = byKey.get(platformId)
    if (!bug) {
      unbound.push({ number: issue.number, platformId })
      continue
    }
    handled.add(issue.id)
    let key
    try {
      key = sourceKey(ref, issue.id)
    } catch {
      unbound.push({ number: issue.number, platformId })
      continue
    }
    bug.sourceKey = key
    bug.instanceUrl = ref.instanceUrl
    bug.repository = ref.repository
    bug.repositoryId = ref.repositoryId
    bug.issueId = issue.id
    bug.number = issue.number
    bug.url = issue.html_url
    bug.title = String(issue.title ?? bug.title ?? '').trim() || bug.title
    bug.sourceState = issue.state === 'closed' ? 'closed' : 'open'
    bug.labels = labelsOf(issue)
    bug.updatedAt = typeof issue.updated_at === 'string' ? issue.updated_at : bug.updatedAt
    bug.syncedAt = now
    bug.externalIssue = {
      ...(bug.externalIssue ?? {}),
      instanceUrl: ref.instanceUrl,
      repository: ref.repository,
      ...(Number.isSafeInteger(ref.repositoryId) ? { repositoryId: ref.repositoryId } : {}),
      issueId: issue.id,
      number: issue.number,
      url: issue.html_url,
      marker: markerFor(teamId, platformId),
      status: 'synced',
      remoteUpdatedAt: typeof issue.updated_at === 'string' ? issue.updated_at : undefined,
    }
    bug.origin = bug.origin ?? 'platform'
  }
  return { bugs: nextBugs, handled, unbound }
}
