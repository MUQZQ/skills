/** A rejected CAS is never retried or converted to an unsafe whole-row write. */
export class TeamConflictError extends Error {
  constructor(message = 'Team write rejected: revision conflict, insufficient permission, deleted target, or validation failure; read again and confirm explicitly') {
    super(message)
    this.name = 'TeamConflictError'
    this.status = 409
    this.code = 'TEAM_CONFLICT'
  }
}

export function assertTeamRevision(revision) {
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
    throw new TeamConflictError('Team revision missing or invalid; deploy the CAS contract and read again')
  }
}

export function assertCASChanged(result) {
  if (result?.changes === 0) throw new TeamConflictError()
  if (result?.changes !== 1) throw new Error('Invalid CAS result: expected explicit numeric changes === 1')
}

/** api(kind,name,params); row comes from readTeamRow. Returns the next revision. */
export async function updateTeamCAS(api, row, data, editors) {
  assertTeamRevision(row?.revision)
  if (!Number.isSafeInteger(row?.id) || typeof row?.name !== 'string') throw new Error('Invalid team row')
  const nextEditors = editors ?? (typeof row.editors === 'string' ? JSON.parse(row.editors) : row.editors)
  if (!Array.isArray(nextEditors) || nextEditors.some((v) => typeof v !== 'string')) throw new Error('Invalid team editors')
  const dataJson = typeof data === 'string' ? data : JSON.stringify(data)
  if (typeof dataJson !== 'string') throw new Error('Invalid team data')
  const result = await api('mutations', 'teams.updateCAS', {
    id: row.id,
    name: row.name,
    data: dataJson,
    editors: JSON.stringify(nextEditors),
    expectedRevision: row.revision,
  })
  assertCASChanged(result)
  return row.revision + 1
}

// ---------------------------------------------------------------------------
// 差量写入：整行 data 作为参数会撞网关 1MB 请求体上限（大团队必然超），
// 超过阈值时改为逐项 mutation（按 id 改/加/删任务 + 只改单个顶层键）。
// 服务端由 teams.patchTaskCAS / appendTaskCAS / removeTaskCAS / patchFieldCAS 完成，
// 语义与 teams.updateCAS 对齐：release 字段保留、revision 走 CAS、权限校验一致。
// ---------------------------------------------------------------------------
const WHOLE_ROW_MAX_BYTES = 900 * 1024
/** 由服务端 updateCAS 逻辑保留的字段，比较内容时忽略，避免无意义的重复写入 */
const RELEASE_KEYS = ['releasedAt', 'releaseVersion', 'releaseRegistrationId']

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v) ?? 'null').join(',')}]`
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`
}

function withoutRelease(task) {
  if (!task || typeof task !== 'object') return task
  const rest = { ...task }
  for (const key of RELEASE_KEYS) delete rest[key]
  return rest
}

/** 计算把 oldData 变成 nextData 所需的逐项操作（纯函数，便于单测）。 */
export function planTeamOps(oldData, nextData) {
  if (!oldData || !nextData || typeof oldData !== 'object' || typeof nextData !== 'object') {
    throw new Error('Invalid team data for diff')
  }
  const oldTasks = Array.isArray(oldData.tasks) ? oldData.tasks : []
  const nextTasks = Array.isArray(nextData.tasks) ? nextData.tasks : []
  const oldIds = oldTasks.map((t) => t.id)
  const nextIds = nextTasks.map((t) => t.id)
  if (oldIds.some((id) => typeof id !== 'string') || nextIds.some((id) => typeof id !== 'string')) {
    throw new Error('Task id missing; refusing diff write')
  }
  if (new Set(nextIds).size !== nextIds.length) throw new Error('Duplicate task id in next data; refusing diff write')

  const oldIdSet = new Set(oldIds)
  const nextIdSet = new Set(nextIds)
  const survivorOld = oldIds.filter((id) => nextIdSet.has(id))
  const survivorNext = nextIds.filter((id) => oldIdSet.has(id))
  if (survivorOld.join('\u0000') !== survivorNext.join('\u0000')) {
    throw new Error('任务顺序发生变化，差量写入不支持重排；请改用整行写入或先与维护者确认')
  }

  const oldById = new Map(oldTasks.map((t) => [t.id, t]))
  const nextById = new Map(nextTasks.map((t) => [t.id, t]))
  const removes = oldIds.filter((id) => !nextIdSet.has(id))
  const patches = survivorNext.filter(
    (id) => stableStringify(withoutRelease(oldById.get(id))) !== stableStringify(withoutRelease(nextById.get(id))),
  )
  const appends = nextIds.filter((id) => !oldIdSet.has(id))

  const fields = []
  const nextKeys = Object.keys(nextData).filter((k) => k !== 'tasks')
  for (const key of Object.keys(oldData)) {
    if (key !== 'tasks' && !(key in nextData)) throw new Error(`顶级字段被删除（${key}），差量写入不支持`)
  }
  for (const key of nextKeys) {
    if (stableStringify(oldData[key]) !== stableStringify(nextData[key])) {
      fields.push({ field: key, value: nextData[key] })
    }
  }

  return { removes, patches, appends, fields, nextById }
}

/**
 * 写入团队数据：小数据沿用整行 CAS；超过 900KB 改走差量写入（参数只带增量）。
 * api(kind,name,params); row 来自 readTeamRow（需含 revision）。返回新 revision。
 */
export async function persistTeamData(api, row, data, editors, options = {}) {
  assertTeamRevision(row?.revision)
  const dataJson = typeof data === 'string' ? data : JSON.stringify(data)
  if (typeof dataJson !== 'string') throw new Error('Invalid team data')
  const maxBytes = options.maxWholeRowBytes ?? WHOLE_ROW_MAX_BYTES
  if (Buffer.byteLength(dataJson) <= maxBytes) return updateTeamCAS(api, row, dataJson, editors)

  const nextEditors = editors ?? (typeof row.editors === 'string' ? JSON.parse(row.editors) : row.editors)
  const currentEditors = typeof row.editors === 'string' ? JSON.parse(row.editors) : row.editors
  if (stableStringify(nextEditors) !== stableStringify(currentEditors)) {
    throw new Error('差量写入不支持修改 editors；请改用整行写入')
  }

  const oldData = JSON.parse(row.data)
  const nextData = JSON.parse(dataJson)
  const ops = planTeamOps(oldData, nextData)
  let revision = row.revision
  const call = async (name, params) => {
    const result = await api('mutations', name, { ...params, id: row.id, expectedRevision: revision })
    assertCASChanged(result)
    revision += 1
  }

  for (const { field, value } of ops.fields) {
    await call('teams.patchFieldCAS', { field, value: JSON.stringify(value) })
  }
  for (const taskId of ops.removes) await call('teams.removeTaskCAS', { taskId })
  for (const taskId of ops.patches) await call('teams.patchTaskCAS', { taskId, task: JSON.stringify(ops.nextById.get(taskId)) })
  for (const taskId of ops.appends) await call('teams.appendTaskCAS', { task: JSON.stringify(ops.nextById.get(taskId)) })

  if (options.verify) {
    const fresh = await options.verify()
    if (fresh && typeof fresh === 'number' && fresh !== revision) {
      throw new TeamConflictError(`差量写入后 revision 不一致：本地 ${revision}，服务端 ${fresh}`)
    }
  }
  return revision
}
