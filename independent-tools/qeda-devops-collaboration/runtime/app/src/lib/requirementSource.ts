import type { GiteaIssueSnapshot, GiteaPullRequest, SyncHealthRecord } from '../types/index.ts'

type UnknownRow = Record<string, unknown>
const record = (value: unknown): value is UnknownRow => !!value && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const iso = (value: unknown): string | undefined => text(value) && Number.isFinite(Date.parse(text(value))) ? text(value) : undefined

export function sourceHttpUrl(value: unknown): string | undefined {
  const raw = text(value)
  if (!raw) return undefined
  try {
    const url = new URL(raw)
    return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password
      ? raw
      : undefined
  } catch {
    return undefined
  }
}

export function normalizeGiteaIssue(raw: unknown): GiteaIssueSnapshot | undefined {
  if (!record(raw)) return undefined
  const instanceUrl = sourceHttpUrl(raw.instanceUrl)
  const url = sourceHttpUrl(raw.url)
  const sourceKey = text(raw.sourceKey)
  const repository = text(raw.repository)
  const syncedAt = iso(raw.syncedAt)
  if (!instanceUrl || !url || !sourceKey || !repository || !syncedAt || !positiveId(raw.issueId) || !positiveId(raw.number)) return undefined
  if (raw.state !== 'open' && raw.state !== 'closed') return undefined
  const labels = Array.isArray(raw.labels) ? raw.labels.filter((label): label is string => typeof label === 'string') : []
  const assignees = Array.isArray(raw.assignees) ? raw.assignees.flatMap((assignee) => {
    if (!record(assignee) || !text(assignee.login)) return []
    return [{ ...assignee, login: text(assignee.login), name: text(assignee.name) || undefined }]
  }) : []
  return {
    ...raw,
    sourceKey,
    instanceUrl,
    repository,
    repositoryId: positiveId(raw.repositoryId) ? raw.repositoryId : undefined,
    issueId: raw.issueId,
    number: raw.number,
    url,
    title: typeof raw.title === 'string' ? raw.title : '',
    body: typeof raw.body === 'string' ? raw.body : '',
    state: raw.state,
    labels,
    assignees,
    updatedAt: iso(raw.updatedAt),
    syncedAt,
    acceptanceCriteria: typeof raw.acceptanceCriteria === 'string' ? raw.acceptanceCriteria : undefined,
  }
}

export function normalizePullRequests(raw: unknown): GiteaPullRequest[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  return raw.flatMap((value) => {
    if (!record(value) || !positiveId(value.number) || !text(value.repository) || !sourceHttpUrl(value.url)) return []
    if (value.state !== 'open' && value.state !== 'closed') return []
    const key = `${text(value.repository).toLowerCase()}#${value.number}`
    if (seen.has(key)) return []
    seen.add(key)
    const sha = (input: unknown) => /^[a-f\d]{7,64}$/i.test(text(input)) ? text(input).toLowerCase() : undefined
    return [{
      ...value,
      repository: text(value.repository),
      number: value.number,
      url: sourceHttpUrl(value.url)!,
      state: value.state,
      merged: value.merged === true,
      headSha: sha(value.headSha),
      mergeSha: sha(value.mergeSha),
      updatedAt: iso(value.updatedAt),
    } as GiteaPullRequest]
  })
}

export function normalizeSyncHealth(raw: unknown): SyncHealthRecord[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  return raw.flatMap((value) => {
    if (!record(value) || !['issues', 'pulls', 'requirements-out', 'bugs-out'].includes(String(value.kind))) return []
    const instanceUrl = sourceHttpUrl(value.instanceUrl)
    const repository = text(value.repository)
    const attemptedAt = iso(value.attemptedAt)
    if (!instanceUrl || !repository || !attemptedAt || (value.status !== 'success' && value.status !== 'error')) return []
    const key = `${instanceUrl.toLowerCase()}|${repository.toLowerCase()}|${value.kind}`
    if (seen.has(key)) return []
    seen.add(key)
    const counts = record(value.counts) ? value.counts : {}
    const count = (key: string) => typeof counts[key] === 'number' && Number.isSafeInteger(counts[key]) && counts[key] >= 0 ? counts[key] as number : 0
    return [{
      ...value,
      kind: value.kind as SyncHealthRecord['kind'],
      instanceUrl,
      repository,
      attemptedAt,
      successAt: iso(value.successAt),
      status: value.status,
      counts: {
        created: count('created'),
        updated: count('updated'),
        movedIn: count('movedIn'),
        movedOut: count('movedOut'),
        conflicts: count('conflicts'),
        pending: count('pending'),
        skipped: count('skipped'),
      },
      error: value.status === 'error' ? text(value.error).slice(0, 500) || '同步失败，详细原因请查看连接器日志' : undefined,
    } as SyncHealthRecord]
  })
}

export interface SyncHealthSummary {
  state: 'never' | 'error' | 'stale' | 'success'
  label: string
  lastSuccess?: string
}

export function summarizeSyncHealth(health: SyncHealthRecord, now = Date.now()): SyncHealthSummary {
  const lastSuccess = health.successAt
  if (health.status === 'error') return { state: 'error', label: '同步失败', lastSuccess }
  const timestamp = lastSuccess ? Date.parse(lastSuccess) : NaN
  if (!Number.isFinite(timestamp)) return { state: 'never', label: '尚无成功记录' }
  if (now - timestamp > 24 * 60 * 60 * 1000) return { state: 'stale', label: '数据已过期（超过 24 小时）', lastSuccess }
  return { state: 'success', label: '最近同步成功', lastSuccess }
}
