#!/usr/bin/env node
/**
 * 平台 → Gitea BUG 出站：只处理平台登记（origin=platform）且未关闭的 BUG 单。
 * 默认 dry-run；--apply 需要 GITEA_WRITE_TOKEN。
 * 幂等顺序：本地 externalIssue 映射 → Issue marker → 才创建。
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
import { applyBugIssue, planBugOutbound } from './lib/bug-outbound.mjs'
import { readTeamRow } from './team-reader.mjs'
import { persistTeamData } from './team-writer.mjs'
import { withRepositoryLock } from './lib/sync-lock.mjs'

const SERVER = (process.env.QEDAWORK_SERVER_URL || 'https://qedai.df2cloud.com').replace(/\/+$/, '')

export async function main(args = process.argv.slice(2), deps = {}) {
  const opts = options(args)
  const teamId = teamNumber(opts.value('team-id'))
  const ref = parseRepository(opts.value('url', DEFAULT_REPOSITORY))
  const apply = opts.flag('apply')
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
    const candidates=selectedId?(data.bugs??[]).filter(b=>b.id===selectedId||b.bugKey===selectedId):data.bugs??[]
    const plan = planBugOutbound({ bugs: candidates, issues, teamId, ref: verified })
    const summary = {
      candidates: plan.plans.length,
      creates: plan.creates.map((item) => item.bug.bugKey),
      binds: plan.binds.map((item) => item.bug.bugKey),
      conflicts: plan.conflicts.map((item) => ({ bugKey: item.bug.bugKey, reason: item.reason })),
    }

    if (!apply) {
      log(JSON.stringify({ teamId, repository: verified.repository, dryRun: true, ...summary }, null, 2))
      return { teamId, repository: verified.repository, dryRun: true, plan }
    }

    const byId = new Map((data.bugs ?? []).map((bug) => [bug.id, bug]))
    const counts = { ...emptyCounts(), conflicts: 0, pending: 0, skipped: 0 }
    for (const item of plan.creates) {
      const issue = await writer.createIssue(item.payload)
      byId.set(item.bug.id, applyBugIssue(item.bug, issue, verified, teamId, now()))
      counts.created += 1
    }
    for (const item of plan.binds) {
      byId.set(item.bug.id, applyBugIssue(item.bug, item.remoteIssue, verified, teamId, now()))
      counts.updated += 1
    }
    for (const item of plan.conflicts) {
      counts.conflicts += 1
      byId.set(item.bug.id, {
        ...item.bug,
        externalIssue: item.bug.externalIssue
          ? { ...item.bug.externalIssue, status: 'conflict', error: item.reason }
          : item.bug.externalIssue,
      })
    }

    const nextData = mergeHealth(
      { ...data, bugs: (data.bugs ?? []).map((bug) => byId.get(bug.id) ?? bug) },
      { kind: 'bugs-out', ref: verified, attemptedAt: now(), counts },
    )
    await persist(api, row, nextData)
    log(JSON.stringify({ teamId, repository: verified.repository, applied: true, counts, ...summary }, null, 2))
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
