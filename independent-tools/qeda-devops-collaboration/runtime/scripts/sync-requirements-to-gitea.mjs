#!/usr/bin/env node
/**
 * 平台 → Gitea 出站：只把已经就绪的 US 建/更为 Gitea Issue；BUG 直接在仓库 Issue 承载，不出站。
 *
 * 默认 dry-run；必须显式 --apply 才写 Gitea 与平台。
 * 幂等顺序：本地 externalIssue 映射 → Issue 正文 marker → 才创建。
 * 创建成功但平台回执失败时，下一轮按 marker 对账；禁止按标题猜单。
 */
import {
  DEFAULT_REPOSITORY,
  emptyCounts,
  fail,
  isMain,
  mergeHealth,
  options,
  parseRepository,
  sanitizedError,
  teamNumber,
  validateTasks,
} from './lib/gitea-sync-common.mjs'
import { createPlatformApi } from './lib/gitea-sync-io.mjs'
import { createGiteaWriter } from './lib/gitea-write-io.mjs'
import {
  externalIssueRef,
  planOutbound,
} from './lib/requirement-outbound.mjs'
import { readTeamRow } from './team-reader.mjs'
import { persistTeamData } from './team-writer.mjs'
import { withRepositoryLock } from './lib/sync-lock.mjs'

const SERVER = (process.env.QEDAWORK_SERVER_URL || 'https://qedai.df2cloud.com').replace(/\/+$/, '')

function parentLabelFor(data) {
  const byId = new Map(data.tasks.map((task) => [task.id, task]))
  return (task) => {
    if (!task.parentId) return undefined
    const parent = byId.get(task.parentId)
    return parent ? parent.requirementKey ?? parent.title : task.parentId
  }
}

function summary(plan) {
  return {
    candidates: plan.candidates.length,
    creates: plan.creates.map((item) => item.taskId),
    binds: plan.binds.map((item) => item.taskId),
    updates: plan.updates.map((item) => item.taskId),
    conflicts: plan.conflicts.map((item) => ({ taskId: item.taskId, reason: item.reason })),
    skips: plan.skips.map((item) => ({ taskId: item.taskId, reason: item.reason })),
    noops: plan.noops.map((item) => item.taskId),
  }
}

async function persistHealthError(api, teamId, ref, error, now, loadTeam, persist) {
  try {
    const fresh = await loadTeam(api, teamId)
    const data = JSON.parse(fresh.data)
    const next = mergeHealth(data, {
      kind: 'requirements-out',
      ref,
      attemptedAt: now,
      counts: { ...emptyCounts(), conflicts: 0, pending: 0, skipped: 0 },
      error,
    })
    await persist(api, fresh, next)
  } catch {
    // 健康度写失败不覆盖原始错误
  }
}

export async function main(args = process.argv.slice(2), deps = {}) {
  const opts = options(args)
  const teamId = teamNumber(opts.value('team-id'))
  const ref = parseRepository(opts.value('url', DEFAULT_REPOSITORY))
  const apply = opts.flag('apply')
  const dryRun = !apply
  const now = deps.now ?? (() => new Date().toISOString())
  const log = deps.log ?? console.log

  const writeToken = process.env.GITEA_WRITE_TOKEN || ''
  const readToken = process.env.GITEA_TOKEN || writeToken
  if (apply && !writeToken) fail('MISSING_GITEA_WRITE_TOKEN')

  const key = process.env.QEDAWORK_API_KEY
  if (!key) fail('MISSING_PLATFORM_API_KEY')
  const api = deps.api ?? createPlatformApi({ server: SERVER, key })
  const loadTeam = deps.loadTeam ?? readTeamRow
  const persist = deps.persist ?? persistTeamData

  const writer = (deps.writerFactory ?? createGiteaWriter)(ref, { token: writeToken, readToken })
  const verified = await writer.repository()
  const execute = async () => {
    const row = await loadTeam(api, teamId)
    const data = JSON.parse(row.data)
    validateTasks(data)
    const issues = await writer.listIssues()
    const selectedId=opts.value('business-id',undefined)
    const plan = planOutbound({
      tasks: selectedId?data.tasks.filter(t=>t.id===selectedId||t.requirementKey===selectedId):data.tasks,
      stages: data.stages,
      teamId,
      ref: verified,
      issues,
      parentLabelFor: parentLabelFor(data),
    })

    if (dryRun) {
      log(JSON.stringify({ teamId, repository: verified.repository, dryRun: true, ...summary(plan) }, null, 2))
      return { teamId, repository: verified.repository, dryRun: true, plan }
    }

    const nextById = new Map(data.tasks.map((task) => [task.id, task]))
    const counts = { ...emptyCounts(), conflicts: 0, pending: 0, skipped: 0 }

    try {
      for (const item of plan.binds) {
        const task = nextById.get(item.taskId)
        nextById.set(task.id, {
          ...task,
          externalIssue: externalIssueRef(item.remoteIssue, verified, teamId, task, item.payload.hash, now()),
        })
        counts.updated += 1
      }
      for (const item of plan.creates) {
        const task = data.tasks.find((candidate) => candidate.id === item.taskId)
        if (!task) continue
        const issue = await writer.createIssue({ title: item.payload.title, body: item.payload.body })
        nextById.set(task.id, {
          ...task,
          externalIssue: externalIssueRef(issue, verified, teamId, task, item.payload.hash, now()),
        })
        counts.created += 1
      }
      for (const item of plan.updates) {
        const task = data.tasks.find((candidate) => candidate.id === item.taskId)
        if (!task) continue
        const issue = await writer.updateIssue(item.remoteIssue.number, {
          title: item.payload.title,
          body: item.payload.body,
        })
        nextById.set(task.id, {
          ...task,
          externalIssue: externalIssueRef(issue, verified, teamId, task, item.payload.hash, now()),
        })
        counts.updated += 1
      }
      for (const item of plan.conflicts) {
        counts.conflicts += 1
        const task = data.tasks.find((candidate) => candidate.id === item.taskId)
        if (!task) continue
        nextById.set(task.id, {
          ...task,
          externalIssue: {
            ...(item.remoteIssue ? externalIssueRef(item.remoteIssue, verified, teamId, task, task.externalIssue?.lastProjectedHash, now()) : task.externalIssue),
            status: 'conflict', error: item.reason,
          },
        })
      }
      for (const item of plan.skips) counts.skipped += 1
    } catch (error) {
      await persistHealthError(api, teamId, verified, error, now(), loadTeam, persist)
      throw error
    }

    const nextData = mergeHealth(
      { ...data, tasks: data.tasks.map((task) => nextById.get(task.id)) },
      { kind: 'requirements-out', ref: verified, attemptedAt: now(), counts },
    )
    await persist(api, row, nextData)

    log(JSON.stringify({ teamId, repository: verified.repository, applied: true, counts, ...summary(plan) }, null, 2))
    return { teamId, repository: verified.repository, applied: true, counts, plan }
  }
  return apply ? (deps.withLock ?? withRepositoryLock)(api, verified, teamId, execute) : execute()
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(JSON.stringify({ ok: false, error: sanitizedError(error) }))
    process.exitCode = 1
  })
}
