import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export const DEFAULT_REPOSITORY = 'https://qedai.df2cloud.com:60001/QEDA/QEDAgent'
export const emptyCounts = () => ({ created: 0, updated: 0, movedIn: 0, movedOut: 0 })
export class SyncError extends Error {
  constructor(code) { super(code); this.name = 'SyncError'; this.code = code }
}
export const fail = (code) => { throw new SyncError(code) }
export const positiveInteger = (n) => Number.isSafeInteger(n) && n > 0
export const sameRepository = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()
export const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, canonical(value[key])]))
}

export function parseRepository(value) {
  let url
  try { url = new URL(value) } catch { fail('INVALID_REPOSITORY_URL') }
  const parts = url.pathname.split('/').filter(Boolean)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || parts.length < 2 ||
      (parts.length > 2 && !['issues', 'pulls'].includes(parts[2])) || parts.length > 3 || url.search || url.hash) fail('INVALID_REPOSITORY_URL')
  const [owner, raw] = parts
  const repo = raw.replace(/\.git$/, '')
  if (![owner, repo].every((s) => /^[\w.-]+$/.test(s) && s !== '.' && s !== '..')) fail('INVALID_REPOSITORY_URL')
  return { instanceUrl: url.origin, repository: `${owner}/${repo}` }
}

export function verifiedRepository(configured, metadata) {
  if (!metadata || !positiveInteger(metadata.id) || !sameRepository(metadata.full_name, configured.repository)) fail('REPOSITORY_NOT_VERIFIED')
  if (metadata.html_url && !sameRepositoryUrl(metadata.html_url, configured)) fail('REPOSITORY_NOT_VERIFIED')
  return { ...configured, repository: metadata.full_name, repositoryId: metadata.id }
}
function sameRepositoryUrl(value, ref) {
  try {
    const parsed = parseRepository(value)
    return parsed.instanceUrl === ref.instanceUrl && sameRepository(parsed.repository, ref.repository)
  } catch { return false }
}

export function sourceKey(ref, issueId) {
  if (!positiveInteger(issueId)) fail('INVALID_ISSUE_ID')
  return `${ref.instanceUrl}|${positiveInteger(ref.repositoryId) ? `id:${ref.repositoryId}` : `repo:${ref.repository.toLowerCase()}`}|issue:${issueId}`
}
export function sourceBelongsTo(task, ref) {
  const source = task.gitea
  if (!source || source.instanceUrl !== ref.instanceUrl || !positiveInteger(source.issueId)) return false
  if (positiveInteger(source.repositoryId) && positiveInteger(ref.repositoryId)) {
    if (source.repositoryId !== ref.repositoryId) return false
  } else if (!sameRepository(source.repository, ref.repository)) return false
  try { return source.sourceKey === sourceKey(source, source.issueId) } catch { return false }
}
export function issueUrlMatches(value, ref, number) {
  try {
    const u = new URL(value)
    return !u.username && !u.password && u.origin === ref.instanceUrl &&
      u.pathname.toLowerCase() === `/${ref.repository}/issues/${number}`.toLowerCase()
  } catch { return false }
}

/** An unqualified legacy ID is NOT evidence of provenance. Require a verified repo and an exact source URL in the old note. */
export function legacyMatches(task, issue, ref) {
  if (!positiveInteger(ref.repositoryId) || task.gitea || task.id !== `gitea-${issue.number}`) return false
  const urls = String(task.note ?? '').match(/https?:\/\/[^\s<>"'`\])，。；;]+/g) ?? []
  const issueUrls = urls.filter((value) => /\/issues\/\d+/i.test(value))
  return issueUrls.length > 0 && issueUrls.every((value) => issueUrlMatches(value, ref, issue.number))
}
export function matchesIssue(task, issue, ref) {
  return sourceBelongsTo(task, ref) ? task.gitea.issueId === issue.id && task.gitea.number === issue.number : legacyMatches(task, issue, ref)
}
export function taskIdFor(ref, issueId) {
  return `gitea-${createHash('sha256').update(sourceKey(ref, issueId)).digest('hex').slice(0, 32)}`
}
export function validateTasks(data) {
  if (!data || !Array.isArray(data.tasks)) fail('INVALID_TEAM_TASKS')
  const ids = new Set()
  for (const task of data.tasks) {
    if (!task || typeof task.id !== 'string' || ids.has(task.id)) fail('INVALID_OR_DUPLICATE_TASK_ID')
    ids.add(task.id)
  }
}
export function validateIssue(issue, ref) {
  if (!issue || !positiveInteger(issue.id) || !positiveInteger(issue.number) || !['open', 'closed'].includes(issue.state) ||
      typeof issue.title !== 'string' || (issue.body != null && typeof issue.body !== 'string') ||
      !issueUrlMatches(issue.html_url, ref, issue.number)) fail('INVALID_ISSUE')
}

/** Error bodies/messages are untrusted and may contain keys or request bodies. Persist only our own fixed codes. */
export function sanitizedError(error) {
  if (error instanceof SyncError && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)) return error.code
  if (error?.code === 'TEAM_CONFLICT' || error?.status === 409) return 'TEAM_CONFLICT'
  return 'SYNC_OPERATION_FAILED'
}
export function mergeHealth(data, { kind, ref, attemptedAt, counts, error }) {
  if (data.syncHealth !== undefined && !Array.isArray(data.syncHealth)) fail('INVALID_SYNC_HEALTH')
  const previous = (data.syncHealth ?? []).find((h) => h.kind === kind && h.instanceUrl === ref.instanceUrl && sameRepository(h.repository, ref.repository))
  const entry = {
    kind, instanceUrl: ref.instanceUrl, repository: ref.repository, attemptedAt,
    ...((error ? previous?.successAt : attemptedAt) ? { successAt: error ? previous.successAt : attemptedAt } : {}),
    status: error ? 'error' : 'success', counts: { ...counts }, ...(error ? { error: sanitizedError(error) } : {}),
  }
  return { ...data, syncHealth: [...(data.syncHealth ?? []).filter((h) => !(h.kind === kind && h.instanceUrl === ref.instanceUrl && sameRepository(h.repository, ref.repository))), entry] }
}

export function isMain(metaUrl) {
  return !!process.argv[1] && pathToFileURL(process.argv[1]).href === metaUrl
}
export function options(args) {
  return {
    flag: (name) => args.includes(`--${name}`),
    value(name, fallback) {
      const i = args.indexOf(`--${name}`)
      if (i < 0) return fallback
      if (!args[i + 1] || args[i + 1].startsWith('--')) fail('MISSING_OPTION_VALUE')
      return args[i + 1]
    },
  }
}
export function teamNumber(value, optional = false) {
  if (optional && value === undefined) return undefined
  const n = Number(value)
  if (!positiveInteger(n)) fail('INVALID_TEAM_ID')
  return n
}
