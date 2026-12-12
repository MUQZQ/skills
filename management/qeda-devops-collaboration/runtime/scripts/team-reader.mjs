/** Strict revision-fenced team snapshot. Missing backend contracts fail closed. */
function pickRow(data) {
  if (!data || typeof data !== 'object') return null
  if ('row' in data) return data.row ?? null
  if ('rows' in data) return Array.isArray(data.rows) ? data.rows[0] ?? null : null
  return data
}

function revisionOf(row) {
  const revision = row?.revision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error('Team revision missing or invalid; deploy the CAS contract and read again')
  }
  return revision
}

export async function readTeamRow(api, id, { pageSize = 25 } = {}) {
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0 || pageSize > 500) throw new Error('Invalid pageSize')
  const sk = pickRow(await api('queries', 'teams.getSkeleton', { id }))
  const revision = revisionOf(sk)
  if (typeof sk?.core !== 'string') throw new Error('Invalid team skeleton')
  const core = JSON.parse(sk.core)
  if (!core || typeof core !== 'object' || Array.isArray(core)) throw new Error('Invalid team core')
  const count = pickRow(await api('queries', 'teams.countTasks', { id }))
  if (revisionOf(count) !== revision) throw new Error('Team changed during read; read again explicitly')
  const total = count.total
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) throw new Error('Invalid task count')
  const tasks = []
  let offset = 0
  while (offset < total) {
    // 单页返回体受平台预算约束：超限时自动减半重试，直到能取下该页
    let limit = Math.min(pageSize, total - offset)
    let page = null
    for (;;) {
      try {
        page = await api('queries', 'teams.getTasks', { id, limit, offset })
        break
      } catch (error) {
        const message = String(error?.message ?? error)
        if (limit > 1 && /budget|413/i.test(message)) {
          limit = Math.ceil(limit / 2)
          continue
        }
        throw error
      }
    }
    if (!Array.isArray(page?.rows) || page.rows.length !== limit) {
      throw new Error('Incomplete team task page')
    }
    for (const row of page.rows) {
      const cell = row.task ?? row.value
      const task = typeof cell === 'string' ? JSON.parse(cell) : cell
      if (!task || typeof task !== 'object' || Array.isArray(task)) throw new Error('Invalid task page value')
      tasks.push(task)
    }
    offset += limit
  }
  if (revisionOf(pickRow(await api('queries', 'teams.getRevision', { id }))) !== revision) {
    throw new Error('Team changed during read; read again explicitly')
  }
  if (tasks.length !== total) throw new Error('Incomplete team snapshot')
  const { core: _core, ...meta } = sk
  return { ...meta, revision, data: JSON.stringify({ ...core, tasks }), tasks, paginated: true }
}
