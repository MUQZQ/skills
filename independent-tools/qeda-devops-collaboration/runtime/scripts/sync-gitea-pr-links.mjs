#!/usr/bin/env node
/**
 * Gitea PR → Issue → 团队沙盘任务 关联同步（只读投影）。
 *
 * 依据 QEDASDD 的约定：创建变更时建 issue，PR 描述里有「关联 Issue：.../issues/N」。
 * 本脚本把显式关联的 PR 作为来源事实写到任务的 pullRequests 快照，并镜像 prNumbers /
 * commitShas 供 CI/CD 反查。PR 打开、关闭或合入都不会改变任务的阶段、进度、评审或验收；
 * 「合入」不等于业务验收。
 *
 * 只接受已验证的来源身份：
 *   - 新任务：task.gitea 的 sourceKey 与当前仓库/实例一致；
 *   - 旧任务：仅 gitea-N 不足以证明来源，note 中的 Issue URL 必须精确指向同一仓库。
 *
 * 用法：
 *   # 只看不写（读取团队仍需要平台 key）
 *   QEDAWORK_API_KEY=xxx node scripts/sync-gitea-pr-links.mjs --team-id 6
 *
 *   # 写入
 *   QEDAWORK_API_KEY=xxx node scripts/sync-gitea-pr-links.mjs --team-id 6 --apply
 *
 * 可选：
 *   --repo URL          默认 https://qedai.df2cloud.com:60001/QEDA/QEDAgent
 *   --limit 50          每页 PR 数（1–100）
 *   --max-pages 100     分页上限；不完整或超出即失败，不静默截断
 *   --backup-dir DIR    默认 .tmp
 *   --no-backup         不写本地备份（定时任务用）
 *   --apply             写入平台
 *
 * 环境变量：
 *   QEDAWORK_SERVER_URL  默认 https://qedai.df2cloud.com
 *   QEDAWORK_API_KEY     平台读写 key
 *   GITEA_TOKEN          可选；不会输出到日志或健康记录
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {WORK_ITEM_KEY_SOURCE,workItemKeysInText} from '../integrations/business-key.mjs'
import {
  emptyCounts, equal, fail, isMain, issueUrlMatches, legacyMatches, mergeHealth, options,
  parseRepository, positiveInteger, sameRepository, sanitizedError, sourceBelongsTo, teamNumber, validateTasks,
} from './lib/gitea-sync-common.mjs'
import { createGiteaSource, createPlatformApi } from './lib/gitea-sync-io.mjs'
import { readTeamRow } from './team-reader.mjs'
import { persistTeamData } from './team-writer.mjs'

const SERVER = (process.env.QEDAWORK_SERVER_URL || 'https://qedai.df2cloud.com').replace(/\/+$/, '')
const KEY = process.env.QEDAWORK_API_KEY || ''
const TOKEN = process.env.GITEA_TOKEN || ''

const safeIso = (value) => {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : undefined
  const text = typeof value === 'string' ? value.trim() : ''
  return text && Number.isFinite(Date.parse(text)) ? text : undefined
}

const safeSha = (value) => {
  const text = typeof value === 'string' ? value.trim() : ''
  return /^[0-9a-f]{7,64}$/i.test(text) ? text.toLowerCase() : undefined
}

function issueNumberFromUrl(value, ref) {
  if (!ref) return null
  try {
    const parsed = new URL(value)
    const match = /\/issues\/(\d{1,7})\/?$/.exec(parsed.pathname)
    if (!match) return null
    const number = Number(match[1])
    return positiveInteger(number) && issueUrlMatches(value, ref, number) ? number : null
  } catch {
    return null
  }
}

/**
 * Only explicit associations count:
 *   - 「关联 Issue：」行里的 #N / 本仓库 Issue URL；
 *   - close/fix/resolve #N。
 * A URL pointing at another repository is ignored (including markdown link text).
 */
export function issueNumbersFromPr(pr, ref) {
  const text = `${pr?.title ?? ''}\n${pr?.body ?? ''}`
  const out = new Set()
  for (const match of text.matchAll(/关联\s*Issue[：:]\s*([^\n]+)/gi)) {
    let rest = match[1]
    rest = rest.replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (whole, _label, url) => {
      const number = issueNumberFromUrl(url, ref)
      if (number) out.add(number)
      return ' '.repeat(whole.length)
    })
    rest = rest.replace(/https?:\/\/[^\s<>"'`，。；;、,]+/g, (url) => {
      const number = issueNumberFromUrl(url.replace(/[.,;，。；]+$/, ''), ref)
      if (number) out.add(number)
      return ' '.repeat(url.length)
    })
    for (const hash of rest.matchAll(/#(\d{1,7})/g)) {
      const number = Number(hash[1])
      if (positiveInteger(number)) out.add(number)
    }
  }
  for (const match of text.matchAll(/(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d{1,7})/gi)) {
    const number = Number(match[1])
    if (positiveInteger(number)) out.add(number)
  }
  return [...out].sort((a, b) => a - b)
}

/** Runtime-normalized PR fact. Unknown source states fail closed; no field implies acceptance. */
export function normalizePull(pr, ref) {
  if (!pr || !positiveInteger(pr.number) || (pr.state !== 'open' && pr.state !== 'closed')) fail('INVALID_PULL')
  if (!ref || typeof ref.instanceUrl !== 'string' || typeof ref.repository !== 'string') fail('INVALID_REPOSITORY')
  return {
    repository: ref.repository,
    number: pr.number,
    url: `${ref.instanceUrl}/${ref.repository}/pulls/${pr.number}`,
    state: pr.state,
    closed: pr.state === 'closed',
    merged: pr.merged === true || Boolean(pr.merged_at),
    headSha: safeSha(pr.head?.sha),
    mergeSha: safeSha(pr.merge_commit_sha ?? pr.merged_commit_sha),
    updatedAt: safeIso(pr.updated_at),
  }
}

/** Map explicit issue number → all same-repository PRs that link it. */
export function buildPullRequestIndex(pulls, ref) {
  if (!Array.isArray(pulls)) fail('INVALID_PULL_LIST')
  const index = new Map()
  for (const pr of pulls) {
    const normalized = normalizePull(pr, ref)
    for (const number of issueNumbersFromPr(pr, ref)) {
      const list = index.get(number) ?? []
      if (!list.some((item) => item.number === normalized.number)) list.push({ ...normalized })
      index.set(number, list)
    }
  }
  for (const list of index.values()) list.sort((a, b) => a.number - b.number)
  return index
}


/** 显式平台需求编号（US-... / IR-... / RR-...）；用于 PR 只写 US 号、尚未有 Issue 的场景。 */
export function requirementKeysFromPr(pr) {
  const text = `${pr?.title ?? ''}
${pr?.body ?? ''}`
  return workItemKeysInText(text)
}

/** Map explicit platform requirement key → all same-repository PRs that link it. */
export function buildPullRequestKeyIndex(pulls, ref, teamId, uniqueKeys=new Set()) {
  if (!Array.isArray(pulls)) fail('INVALID_PULL_LIST')
  const index = new Map()
  for (const pr of pulls) {
    const normalized = normalizePull(pr, ref)
    const text=`${pr.title??''}\n${pr.body??''}`
    const scoped=[...text.matchAll(new RegExp('qedawork:(\\d+):('+WORK_ITEM_KEY_SOURCE+')\\b','g'))]
    const teams=[...new Set([...text.matchAll(/关联团队[：:]\s*(\d+)/g)].map(m=>Number(m[1])))]
    const bare=requirementKeysFromPr({body:text.replace(new RegExp('qedawork:\\d+:'+WORK_ITEM_KEY_SOURCE+'\\b','g'),'')})
    const keys=teamId===undefined?requirementKeysFromPr(pr):[...scoped.filter(m=>Number(m[1])===teamId).map(m=>m[2]),...bare.filter(key=>teams.length===1?teams[0]===teamId:teams.length===0&&uniqueKeys.has(key))]
    for (const key of [...new Set(keys)]) {
      const list = index.get(key) ?? []
      if (!list.some((item) => item.number === normalized.number)) list.push({ ...normalized })
      index.set(key, list)
    }
  }
  for (const list of index.values()) list.sort((a, b) => a.number - b.number)
  return index
}

/** Verified issue number for a task; unverified legacy ids deliberately return null. */
export function taskIssueNumber(task, ref) {
  if (!task) return null
  if (task.sourceKey && sourceBelongsTo({ gitea: { ...task, repositoryId: task.repositoryId ?? ref.repositoryId } }, ref)
    && issueUrlMatches(task.url, ref, task.number)) return task.number
  if (task.gitea) {
    if (!sourceBelongsTo(task, ref)) return null
    const number = task.gitea.number
    if (!positiveInteger(number) || !issueUrlMatches(task.gitea.url, ref, number)) return null
    return number
  }
  // 出站刚建单、入站尚未写回 gitea 快照时，仍可用 externalIssue 映射关联 PR。
  if (task.externalIssue) {
    const external = task.externalIssue
    if (external.instanceUrl !== ref.instanceUrl) return null
    if (positiveInteger(external.repositoryId) && positiveInteger(ref.repositoryId)) {
      if (external.repositoryId !== ref.repositoryId) return null
    } else if (!sameRepository(external.repository, ref.repository)) {
      return null
    }
    const number = external.number
    if (!positiveInteger(number) || !issueUrlMatches(external.url, ref, number)) return null
    return number
  }
  if (!positiveInteger(ref?.repositoryId)) return null
  const match = /^gitea-(\d+)$/.exec(String(task.id ?? ''))
  if (!match) return null
  const number = Number(match[1])
  return positiveInteger(number) && legacyMatches(task, { number }, ref) ? number : null
}

/**
 * Idempotent projection: replaces pullRequests for matched tasks, mirrors prNumbers, and
 * unions commitShas with every head/merge SHA. Other task fields are untouched.
 */
export function applyPullRequestLinks(tasks, index, ref, keyIndex = null) {
  if (!Array.isArray(tasks)) fail('INVALID_TEAM_TASKS')
  let updated = 0
  let matchedTasks = 0
  const nextTasks = tasks.map((task) => {
    const issueNumber = taskIssueNumber(task, ref)
    const byIssue = issueNumber !== null ? index.get(issueNumber) ?? [] : []
    const businessKey = task.requirementKey ?? task.bugKey
    const byKey = keyIndex && typeof businessKey === 'string'
      ? keyIndex.get(businessKey) ?? []
      : []
    const merged = new Map()
    for (const pull of [...byIssue, ...byKey]) merged.set(`${pull.repository}#${pull.number}`, pull)
    const pulls = [...merged.values()].sort((a, b) => a.number - b.number)
    if (pulls.length === 0) {
      if(!task.pullRequests?.length)return task
      updated++
      const removed=new Set(task.pullRequests.map(p=>p.number))
      return {...task,pullRequests:[],prNumbers:(task.prNumbers??[]).filter(n=>!removed.has(n))}
    }
    matchedTasks++
    const pullRequests = pulls.map((pull) => ({ ...pull }))
    const prNumbers = [...new Set(pullRequests.map((pull) => pull.number))].sort((a, b) => a - b)
    const existingShas = Array.isArray(task.commitShas)
      ? task.commitShas.filter((sha) => typeof sha === 'string' && sha)
      : []
    const prShas = pullRequests.flatMap((pull) => [pull.headSha, pull.mergeSha]).filter(Boolean)
    const commitShas = [...new Set([...existingShas, ...prShas])]
    const nextTask = { ...task, pullRequests, prNumbers, commitShas }
    if (!equal(task, nextTask)) updated++
    return nextTask
  })
  return { tasks: nextTasks, updated, matchedTasks, linkedIssues: index.size }
}

async function persistHealthError(api, teamId, ref, attemptedAt, error) {
  try {
    const fresh = await readTeamRow(api, teamId)
    if (!fresh || typeof fresh.data !== 'string') throw new Error('missing team data')
    const data = JSON.parse(fresh.data)
    validateTasks(data)
    const next = mergeHealth(data, {
      kind: 'pulls', ref, attemptedAt, counts: emptyCounts(), error,
    })
    await persistTeamData(api, { ...fresh, id: teamId }, next)
    console.error(`同步健康度已记录错误（pulls，${sanitizedError(error)}）`)
  } catch {
    console.error('health-not-persisted')
  }
}

async function main() {
  const parsed = options(process.argv.slice(2))
  const teamId = parsed.value('team-id', undefined) === undefined
    ? undefined : teamNumber(parsed.value('team-id'))
  if (teamId === undefined) {
    console.error('需要 --team-id')
    process.exitCode = 1
    return
  }
  const repoUrl = String(parsed.value('repo', process.env.GITEA_URL || 'https://qedai.df2cloud.com:60001/QEDA/QEDAgent'))
  const configured = parseRepository(repoUrl)
  const limit = Number(parsed.value('limit', 50))
  if (!positiveInteger(limit) || limit > 100) fail('INVALID_PAGINATION_OPTIONS')
  const maxPages = Number(parsed.value('max-pages', 100))
  if (!positiveInteger(maxPages)) fail('INVALID_PAGINATION_OPTIONS')
  const backupDir = String(parsed.value('backup-dir', '.tmp'))
  const noBackup = parsed.flag('no-backup')
  const apply = parsed.flag('apply')
  if (apply && !KEY) {
    console.error('--apply 需要 QEDAWORK_API_KEY')
    process.exitCode = 1
    return
  }

  const api = createPlatformApi({ server: SERVER, key: KEY })
  let ref = configured
  const attemptedAt = new Date().toISOString()
  try {
    // Fence the source request too: a slow old PR response cannot overwrite a newer projection.
    const row = await readTeamRow(api, teamId)
    if (!row || typeof row.data !== 'string') throw new Error(`团队 ${teamId} 不存在`)
    const team = JSON.parse(row.data)
    validateTasks(team)
    const source = createGiteaSource(configured, { token: TOKEN, limit, maxPages })
    ref = await source.repository()
    const pulls = await source.pulls()
    const index = buildPullRequestIndex(pulls, ref)
    const uniqueKeys=new Set()
    const ambiguousCandidates=[...new Set(pulls.flatMap(requirementKeysFromPr))]
    for(const key of ambiguousCandidates){
      const owners=await api('queries','workflow.keyOwners',{key})
      if(owners.rows?.length===1&&owners.rows[0].team_id===teamId)uniqueKeys.add(key)
    }
    const keyIndex = buildPullRequestKeyIndex(pulls, ref,teamId,uniqueKeys)
    console.log(`PR：${pulls.length}；显式关联 issue：${index.size}；显式关联需求号：${keyIndex.size}`)

    const result = applyPullRequestLinks(team.tasks, index, ref, keyIndex)
    const bugResult = applyPullRequestLinks(team.bugs ?? [], index, ref, keyIndex)
    const nextData = mergeHealth(
      { ...team, tasks: result.tasks, bugs: bugResult.tasks },
      {
        kind: 'pulls', ref, attemptedAt,
        counts: { ...emptyCounts(), updated: result.updated + bugResult.updated },
      },
    )
    console.log(`任务更新：${result.updated}；匹配到已验证来源的任务：${result.matchedTasks}；映射 issue：${index.size}`)
    if (!apply) {
      console.log('健康度计数（dry-run）：' + JSON.stringify({ ...emptyCounts(), updated: result.updated }))
      console.log('dry-run：未写入。加 --apply 后写入。')
      return
    }

    if (noBackup) {
      console.log('已跳过本地备份（--no-backup）')
    } else {
      mkdirSync(backupDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const backupPath = join(backupDir, `team-${teamId}-pr-links-${stamp}.json`)
      writeFileSync(backupPath, JSON.stringify({ ...row, data: row.data }, null, 2), 'utf8')
      console.log(`原数据备份：${backupPath}`)
    }

    const tasksChanged = !equal(team.tasks, result.tasks) || !equal(team.bugs ?? [], bugResult.tasks)
    const healthChanged = !equal(team.syncHealth ?? [], nextData.syncHealth)
    if (!tasksChanged && !healthChanged) {
      console.log('无需写回。')
      return
    }
    await persistTeamData(api, { ...row, id: teamId }, nextData)
    console.log(`已写回团队 ${teamId}：${result.updated} 个任务补 PR/commit 关联。`)
  } catch (error) {
    if (apply) await persistHealthError(api, teamId, ref, attemptedAt, error)
    throw error
  }
}

if (isMain(import.meta.url)) {
  main().catch((error) => {
    console.error(`PR 关联同步失败：${error?.message ?? error}`)
    process.exitCode = 1
  })
}
