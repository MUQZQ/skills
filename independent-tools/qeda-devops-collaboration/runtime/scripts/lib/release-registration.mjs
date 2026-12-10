import { createHash } from 'node:crypto'

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function requireThat(condition, message) {
  if (!condition) throw new Error(message)
}
function object(value, name) {
  requireThat(value !== null && typeof value === 'object' && !Array.isArray(value), `${name} must be an object`)
}
function text(value, name) {
  requireThat(typeof value === 'string' && value.length > 0 && value.trim() === value, `${name} must be a nonempty trimmed string`)
}
function keys(value, allowed, name) {
  requireThat(Object.keys(value).every((key) => allowed.includes(key)), `${name} contains unknown fields`)
}
function url(value, name) {
  text(value, name)
  let parsed
  try { parsed = new URL(value) } catch { throw new Error(`${name} must be an absolute HTTP(S) URL`) }
  requireThat(['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password, `${name} must be an HTTP(S) URL without credentials`)
}
function positiveInteger(value, name) {
  requireThat(Number.isSafeInteger(value) && value > 0, `${name} must be a positive integer (not a string)`)
}
function unique(values, name) {
  requireThat(new Set(values).size === values.length, `${name} contains duplicates`)
}

/** 只校验显式证据；不探测服务器、不猜日期/版本、不从同月完成任务推断范围。 */
export function validateReleaseManifest(input) {
  object(input, 'manifest')
  keys(input, ['schemaVersion', 'iteration', 'releaseVersion', 'releasedAt', 'evidence', 'teams'], 'manifest')
  requireThat(input.schemaVersion === 1, 'manifest.schemaVersion must be 1')
  requireThat(typeof input.iteration === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(input.iteration), 'manifest.iteration must be YYYY-MM')
  text(input.releaseVersion, 'manifest.releaseVersion')
  requireThat(typeof input.releasedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input.releasedAt) && Number.isFinite(Date.parse(input.releasedAt)), 'manifest.releasedAt must be the actual full ISO timestamp')
  const [year, month, day] = input.releasedAt.slice(0, 10).split('-').map(Number)
  requireThat(month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate(), 'manifest.releasedAt has an invalid calendar date')

  object(input.evidence, 'evidence')
  keys(input.evidence, ['release', 'assets', 'associations'], 'evidence')
  object(input.evidence.release, 'evidence.release')
  keys(input.evidence.release, ['url', 'tag'], 'evidence.release')
  url(input.evidence.release.url, 'evidence.release.url')
  requireThat(input.evidence.release.tag === input.releaseVersion, 'evidence.release.tag must exactly equal releaseVersion')
  requireThat(Array.isArray(input.evidence.assets) && input.evidence.assets.length > 0, 'evidence.assets must not be empty')
  for (const asset of input.evidence.assets) {
    object(asset, 'asset')
    keys(asset, ['name', 'url', 'sha256'], 'asset')
    text(asset.name, 'asset.name')
    url(asset.url, 'asset.url')
    if (asset.sha256 !== undefined) requireThat(typeof asset.sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(asset.sha256), 'asset.sha256 must be a SHA256 digest')
  }
  requireThat(Array.isArray(input.teams) && input.teams.length > 0, 'manifest.teams must not be empty')
  const selected = new Set()
  for (const group of input.teams) {
    object(group, 'team group')
    keys(group, ['teamId', 'taskIds'], 'team group')
    positiveInteger(group.teamId, 'teamId')
    requireThat(Array.isArray(group.taskIds), 'taskIds must be an explicit array (empty means this team has no tasks in the package)')
    for (const taskId of group.taskIds) {
      text(taskId, 'taskId')
      selected.add(JSON.stringify([group.teamId, taskId]))
    }
    unique(group.taskIds, `team ${group.teamId} taskIds`)
  }
  unique(input.teams.map((group) => group.teamId), 'teamIds')
  requireThat(selected.size > 0, 'manifest must contain at least one actual task across its explicit team groups')
  requireThat(Array.isArray(input.evidence.associations), 'evidence.associations must be an array')
  const linked = []
  for (const association of input.evidence.associations) {
    object(association, 'association')
    keys(association, ['teamId', 'taskId', 'pr', 'commits', 'reviewed'], 'association')
    positiveInteger(association.teamId, 'association.teamId')
    text(association.taskId, 'association.taskId')
    const key = JSON.stringify([association.teamId, association.taskId])
    requireThat(selected.has(key), 'association refers to a task outside the manifest')
    requireThat(association.reviewed === true, 'every association must be explicitly reviewed:true')
    requireThat(Array.isArray(association.commits), 'association.commits must be an array')
    requireThat(association.commits.every((sha) => typeof sha === 'string' && /^[a-fA-F0-9]{7,64}$/.test(sha)), 'commits must contain commit SHA values')
    unique(association.commits, 'association.commits')
    if (association.pr !== undefined) {
      object(association.pr, 'association.pr')
      keys(association.pr, ['url', 'number'], 'association.pr')
      url(association.pr.url, 'association.pr.url')
      if (association.pr.number !== undefined) positiveInteger(association.pr.number, 'association.pr.number')
    }
    requireThat(association.pr !== undefined || association.commits.length > 0, 'association needs reviewed PR or commit evidence')
    linked.push(key)
  }
  unique(linked, 'evidence associations')
  requireThat(linked.length === selected.size, 'every selected team/task needs one reviewed PR/commit association')
  return JSON.parse(canonicalJson(input))
}

export function releaseManifestId(manifest) {
  return createHash('sha256').update(canonicalJson(validateReleaseManifest(manifest))).digest('hex')
}

export function registrationReceipt(manifest, group) {
  return {
    manifestId: releaseManifestId(manifest), teamId: group.teamId, taskIds: [...group.taskIds],
    iteration: manifest.iteration, releaseVersion: manifest.releaseVersion,
    releasedAt: manifest.releasedAt, evidence: manifest.evidence,
  }
}

export function preflightTeamRegistration(manifest, group, row) {
  requireThat(row && row.id === group.teamId, `team ${group.teamId} row id mismatch`)
  requireThat(Number.isSafeInteger(row.revision) && row.revision >= 0, `team ${group.teamId} missing valid revision`)
  const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data
  object(data, 'team data')
  requireThat(Array.isArray(data.tasks) && Array.isArray(data.stages), `team ${group.teamId} has invalid tasks/stages`)
  const stages = new Map(data.stages.map((stage) => [stage.id, stage]))
  const receipt = registrationReceipt(manifest, group)
  const work=[...data.tasks,...data.bugs??[]]
  const cycles=Object.fromEntries(group.taskIds.map(id=>[id,work.find(t=>t.id===id)?.executionCycle??1]))
  if(Object.values(cycles).some(c=>c>1))receipt.executionCycles=cycles
  const receipts = data.releaseRegistrations ?? []
  requireThat(Array.isArray(receipts), 'releaseRegistrations must be an array')
  const matches = receipts.filter((item) => item.manifestId === receipt.manifestId)
  requireThat(matches.length <= 1, 'duplicate release registration receipts')
  const replay = matches.length === 1
  if (replay) requireThat(canonicalJson(matches[0]) === canonicalJson(receipt), 'existing manifest receipt conflicts with the requested fact')
  const tasks = group.taskIds.map((taskId) => {
    const matches = [...data.tasks,...data.bugs??[]].filter((task) => task.id === taskId)
    requireThat(matches.length === 1, `team ${group.teamId} task ${taskId} missing or duplicated`)
    const task = matches[0]
    const stage = stages.get(task.stageId)
    const bug=Boolean(task.bugKey||task.sourceKey&&task.sourceState)
    requireThat(bug||stage&&!stage.isPool, `task ${taskId} must have a valid non-pool stage`)
    requireThat(bug?['acceptance','closed'].includes(task.status):stage.isDone === true || (Number.isFinite(task.progress) && task.progress >= 100), `task ${taskId} is not done`)
    requireThat(task.iteration === manifest.iteration, `task ${taskId} belongs to another iteration`)
    if (replay) {
      requireThat(task.releaseRegistrationId === receipt.manifestId && task.releasedAt === manifest.releasedAt && task.releaseVersion === manifest.releaseVersion, `task ${taskId} does not match the existing receipt`)
    } else {
      requireThat(!task.releasedAt && !task.releaseVersion && !task.releaseRegistrationId, `task ${taskId} already has a conflicting or legacy release fact`)
      requireThat(!receipts.some((item) => Array.isArray(item.taskIds) && item.taskIds.includes(taskId)&&(item.executionCycles?.[taskId]??1)===(task.executionCycle??1)), `task ${taskId} already belongs to a registration receipt`)
    }
    return task
  })
  if (replay) {
    requireThat(![...data.tasks,...data.bugs??[]].some((task) => task.releaseRegistrationId === receipt.manifestId && !group.taskIds.includes(task.id)), 'existing receipt has tasks outside the exact manifest')
  }
  return { teamId: group.teamId, row, data, tasks, receipt, replay, expectedRevision: row.revision }
}

/** 全团队预检先完成，之后才允许第一笔 mutation；冲突绝不盲重试。 */
export async function prepareReleaseRegistration(manifestInput, loadTeam) {
  const manifest = validateReleaseManifest(manifestInput)
  const prepared = []
  for (const group of manifest.teams) {
    prepared.push(preflightTeamRegistration(manifest, group, await loadTeam(group.teamId)))
  }
  return { manifest, manifestId: releaseManifestId(manifest), prepared }
}

/** 持久化后事件单独幂等投影；失败返回可重放报告，不假装跨团队原子。 */
export async function applyReleaseRegistration(plan, { api, loadTeam, emitEvents }) {
  const report = { manifestId: plan.manifestId, teams: [], partialFailure: false }
  for (const team of plan.prepared) {
    const result = { teamId: team.teamId, taskIds: team.receipt.taskIds, status: 'pending', replay: team.replay, expectedRevision: team.expectedRevision, events: 'pending' }
    report.teams.push(result)
    try {
      const response = await api('mutations', 'teams.registerReleaseCAS', {
        id: team.teamId, expectedRevision: team.expectedRevision, manifestId: plan.manifestId,
        iteration: plan.manifest.iteration, releaseVersion: plan.manifest.releaseVersion,
        releasedAt: plan.manifest.releasedAt, taskIds: JSON.stringify(team.receipt.taskIds),
        evidence: canonicalJson(plan.manifest.evidence),
        ...(team.receipt.executionCycles?{executionCycles:JSON.stringify(team.receipt.executionCycles)}:{}),
      })
      if(response?.changes===0)throw Object.assign(new Error('release registration revision/admission conflict'),{code:'TEAM_CONFLICT',status:409})
      requireThat(response?.changes === 1, 'registration returned no strict single-row confirmation')
      result.status = 'write-confirmed'
      const row = await loadTeam(team.teamId)
      const group = plan.manifest.teams.find((item) => item.teamId === team.teamId)
      const verified = preflightTeamRegistration(plan.manifest, group, row)
      requireThat(verified.replay && row.revision >= team.expectedRevision + 1, 'registration receipt/revision verification failed')
      result.revision = row.revision
      result.status = 'registered'
      await emitEvents(team, plan)
      result.events = 'confirmed'
    } catch (error) {
      result.message = error instanceof Error ? error.message : String(error)
      result.retryable = error?.status === 409 || ['TEAM_CONFLICT','PLATFORM_HTTP_409'].includes(error?.code)
      if (result.status === 'pending') result.status = 'unconfirmed'
      if (result.events === 'pending') result.events = 'replay-required'
      report.partialFailure = true
    }
  }
  return report
}

export function releaseDeliveryEvents(team, plan) {
  return team.tasks.map((task) => ({
    taskId: task.id, iteration: plan.manifest.iteration, eventType: 'released',
    fromStageId: task.stageId, toStageId: task.stageId, workload: task.workload ?? 0,
    actor: 'release-registration', source: 'release',
    externalId: `release:${plan.manifestId}:${team.teamId}:${task.id}`,
    occurredAt: plan.manifest.releasedAt,
    payload: { manifestId: plan.manifestId, releaseVersion: plan.manifest.releaseVersion },
  }))
}
