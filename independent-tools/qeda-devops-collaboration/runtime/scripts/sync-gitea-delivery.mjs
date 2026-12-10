#!/usr/bin/env node
/**
 * Gitea Actions / Release → 团队沙盘 交付数据同步。
 *
 * 拉取 Gitea 仓库的 workflow runs 与 releases，写入 QEDAWork 的 ci_runs / deployments 表，
 * 供「交付与负载」页计算 CI 健康度、部署频率、变更前置时间和变更失败率。
 *
 * 用法：
 *   # 只看不写（默认）
 *   GITEA_TOKEN=xxx node scripts/sync-gitea-delivery.mjs --team-id 6 --repo https://qedai.df2cloud.com:60001/QEDA/QEDAgent
 *
 *   # 真正写入
 *   QEDAWORK_API_KEY=xxx GITEA_TOKEN=xxx node scripts/sync-gitea-delivery.mjs \
 *     --team-id 6 --repo https://qedai.df2cloud.com:60001/QEDA/QEDAgent --apply
 *
 * 常用参数：
 *   --since-days 7          只同步最近 N 天的 CI run（默认 7；该仓库每天 runs 很多）
 *   --release-days 90       只同步最近 N 天的 release/deploy（默认 90，覆盖 DORA 30 天窗口）
 *   --max-runs 2000         最多拉取多少条 run（防止一次同步几万条）
 *   --workflow REGEX        只同步匹配的 workflow（如 "DSH CI|OpenSpec CI"）
 *   --limit 50              每页条数（默认 50，最多 100）
 *   --deploy-workflow REGEX 把匹配的 workflow 视为部署（默认 deploy|release|publish|cd）
 *   --deploy-environment    部署环境名（默认 production；测试环境可传 test）
 *   --no-commit-dates       不逐条查 commit 时间（更快，但变更前置时间会缺样本）
 *   --dry-run               显式只看不写
 *
 * 环境变量：
 *   GITEA_TOKEN              Gitea access token（私有仓库必需；公开仓库可留空）
 *   GITEA_URL                仓库地址，默认取 gitea-lib 的 DEFAULT_GITEA_URL
 *   QEDAWORK_SERVER_URL      默认 https://qedai.df2cloud.com
 *   QEDAWORK_API_KEY         写入团队的 owner API key（--apply 时必填）
 */
import { DEFAULT_GITEA_URL, parseRepoUrl, syncedTaskId } from './gitea-lib.mjs'
import {assertCredentialOrigin} from './lib/credential-origin.mjs'
import {resolveWorkflowName} from './lib/workflow-name.mjs'

const SERVER = (process.env.QEDAWORK_SERVER_URL || 'https://qedai.df2cloud.com').replace(/\/+$/, '')
const API_KEY = process.env.QEDAWORK_API_KEY || ''
const GITEA_TOKEN = process.env.GITEA_TOKEN || ''
const args = process.argv.slice(2)

if (args.includes('--help') || args.includes('-h')) {
  console.log(`用法:
  GITEA_TOKEN=xxx node scripts/sync-gitea-delivery.mjs --team-id 6 --repo https://qedai.df2cloud.com:60001/QEDA/QEDAgent
  QEDAWORK_API_KEY=xxx GITEA_TOKEN=xxx node scripts/sync-gitea-delivery.mjs --team-id 6 --repo <repo-url> --apply

参数:
  --team-id N            团队 id
  --repo URL             Gitea 仓库地址（默认 GITEA_URL 或 gitea-lib 默认值）
  --since-days 7         只同步最近 N 天的 CI run
  --release-days 90      只同步最近 N 天的 release/deploy
  --max-runs 2000        最多拉取 run 数
  --workflow REGEX       只同步匹配的 workflow
  --deploy-workflow RE   视为部署的 workflow（默认 deploy|release|publish|cd）
  --deploy-environment   默认 production
  --no-commit-dates      不查 commit 时间（更快）
  --apply                写入平台；不加则 dry-run
  --dry-run              显式只看不写`)
  process.exit(0)
}

function opt(name, fallback) {
  const i = args.indexOf(`--${name}`)
  if (i < 0) return fallback
  const v = args[i + 1]
  return v && !v.startsWith('--') ? v : true
}
function flag(name) {
  return args.includes(`--${name}`)
}

const repoUrl = String(opt('repo', process.env.GITEA_URL || DEFAULT_GITEA_URL))
const ref = parseRepoUrl(repoUrl)
if (!ref) {
  console.error(`仓库地址无法解析：${repoUrl}`)
  process.exit(1)
}
const teamId = Number(opt('team-id', process.env.QEDAWORK_TEAM_ID || 0))
const sinceDays = Math.max(1, Number(opt('since-days', 7)))
const releaseDays = Math.max(1, Number(opt('release-days', 90)))
const pageSize = Math.min(100, Math.max(1, Number(opt('limit', 50))))
const maxPages = Math.max(1, Number(opt('max-pages', 40)))
const maxRuns = Math.max(1, Number(opt('max-runs', 2000)))
const workflowRe = opt('workflow', null) ? new RegExp(String(opt('workflow', '')), 'i') : null
const apply = flag('apply') && !flag('dry-run')
const deployRe = new RegExp(String(opt('deploy-workflow', 'deploy|release|publish|cd')), 'i')
const deployEnvironment = String(opt('deploy-environment', 'production'))
const withCommitDates = !flag('no-commit-dates')
const since = new Date(Date.now() - sinceDays * 86400000)
const releaseSince = new Date(Date.now() - releaseDays * 86400000)

if (apply && (!teamId || !API_KEY)) {
  console.error('--apply 需要 --team-id 和 QEDAWORK_API_KEY')
  process.exit(1)
}

const headers = { Accept: 'application/json' }
if (GITEA_TOKEN) headers.Authorization = `token ${GITEA_TOKEN}`
if (GITEA_TOKEN) assertCredentialOrigin(ref.base,'GITEA_ALLOWED_ORIGINS')

async function giteaGet(pathname) {
  const url = `${ref.base}/api/v1/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}${pathname}`
  const res = await fetch(url, { headers,redirect:'error',signal:AbortSignal.timeout(30000) })
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Gitea 鉴权失败（HTTP ${res.status}）：请设置 GITEA_TOKEN，且 token 有 repo 读权限`)
  }
  if (res.status === 404) {
    throw new Error(`Gitea 接口 404：${pathname}（仓库地址或 Gitea 版本不支持 Actions API）`)
  }
  if (!res.ok) throw new Error(`Gitea 接口 HTTP ${res.status}：${pathname}`)
  return res.json()
}

const commitCache = new Map()

async function commitTime(sha) {
  if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha) || !withCommitDates) return null
  if (commitCache.has(sha)) return commitCache.get(sha)
  try {
    const data = await giteaGet(`/git/commits/${encodeURIComponent(sha)}`)
    const at = data?.commit?.committer?.date || data?.commit?.author?.date || null
    commitCache.set(sha, at)
    return at
  } catch {
    commitCache.set(sha, null)
    return null
  }
}

function issueNumberFromText(text) {
  if (!text) return null
  const patterns = [
    /#(\d{1,6})/,
    /\b(?:issue|bug|feat|feature)[-_/ ]?(\d{1,6})\b/i,
    /\bQEDA[-_ ]?(\d{1,6})\b/i,
    /\/(\d{1,6})[-_/]/,
  ]
  for (const re of patterns) {
    const m = re.exec(text)
    if (m) return Number(m[1])
  }
  return null
}

function taskIdFor(...parts) {
  for (const part of parts) {
    const n = issueNumberFromText(part)
    if (n) return syncedTaskId(n)
  }
  return null
}

function iterationFromText(text) {
  if (!text) return null
  const m = /(\d{4})-(\d{2})/.exec(text)
  return m ? `${m[1]}-${m[2]}` : null
}

async function listRuns() {
  const out = []
  let truncated = false
  for (let page = 1; page <= maxPages; page++) {
    const data = await giteaGet(`/actions/runs?limit=${pageSize}&page=${page}`)
    const batch = Array.isArray(data) ? data : data?.workflow_runs ?? data?.runs ?? []
    if (!Array.isArray(batch) || batch.length === 0) break
    for (const run of batch) {
      const name = String(run.name ?? run.workflow_id ?? '')
      if (workflowRe && !workflowRe.test(name)) continue
      out.push(run)
      if (out.length >= maxRuns) {
        truncated = true
        return { runs: out, truncated }
      }
    }
    if (batch.length < pageSize) break
    const oldest = batch[batch.length - 1]
    const ts = oldest?.created_at || oldest?.started_at
    if (ts && new Date(ts) < since) break
  }
  return { runs: out, truncated }
}

async function listReleases() {
  const out = []
  for (let page = 1; page <= 10; page++) {
    const data = await giteaGet(`/releases?limit=${pageSize}&page=${page}`)
    const batch = Array.isArray(data) ? data : []
    if (batch.length === 0) break
    out.push(...batch)
    if (batch.length < pageSize) break
    const oldest = batch[batch.length - 1]
    if (oldest?.created_at && new Date(oldest.created_at) < releaseSince) break
  }
  return out
}

function runToCiRun(run) {
  const sha = run.head_sha ?? run.commit_sha ?? null
  const branch = run.head_branch ?? run.branch ?? null
  const title = run.display_title ?? run.title ?? run.name ?? ''
  return {
    repo: `${ref.owner}/${ref.repo}`,
    runId: String(run.id ?? run.run_id),
    workflow: String(run.resolvedWorkflowName ?? run.name ?? run.workflow_name ?? run.workflow_id ?? 'workflow'),
    branch,
    commitSha: sha,
    event: run.event ?? null,
    status: String(run.status ?? 'unknown'),
    conclusion: run.conclusion ?? null,
    startedAt: run.started_at ?? run.created_at ?? null,
    finishedAt: run.completed_at ?? (run.status === 'completed' ? run.updated_at : null) ?? null,
    htmlUrl: run.html_url ?? `${ref.base}/${ref.owner}/${ref.repo}/actions/runs/${run.id ?? run.run_id}`,
    taskId: taskIdFor(branch, title),
    iteration: iterationFromText(branch) ?? iterationFromText(title),
    payload: JSON.stringify({
      runNumber: run.run_number ?? null,
      workflowId: run.workflow_id ?? null,
      actor: run.actor?.login ?? run.trigger_user?.login ?? null,
      displayTitle: title,
    }),
  }
}

async function releaseToDeployment(release) {
  const text = `${release.tag_name ?? ''} ${release.name ?? ''} ${release.body ?? ''}`
  const tag = String(release.tag_name ?? release.name ?? '')
  const isTrial = /^trial-/i.test(tag) || release.prerelease === true
  // trial-xxxx / 预发布算 staging；正式稳定版算 production；草稿不算部署
  const environment = release.draft ? 'draft' : isTrial ? 'staging' : 'production'
  let commitSha = /^[0-9a-f]{7,40}$/i.test(String(release.target_commitish ?? '')) ? release.target_commitish : null
  if (!commitSha && tag) {
    try {
      const tagInfo = await giteaGet(`/tags/${encodeURIComponent(tag)}`)
      commitSha = tagInfo?.commit?.sha ?? tagInfo?.sha ?? null
    } catch {
      // release 详情里没有 SHA 时允许缺 commitAt
    }
  }
  return {
    repo: `${ref.owner}/${ref.repo}`,
    environment,
    version: tag || null,
    commitSha,
    status: release.draft ? 'draft' : 'success',
    startedAt: release.created_at ?? null,
    finishedAt: release.published_at ?? release.created_at ?? null,
    htmlUrl: release.html_url ?? `${ref.base}/${ref.owner}/${ref.repo}/releases/tag/${encodeURIComponent(tag)}`,
    source: 'gitea-release',
    externalId: `release:${release.id}`,
    taskId: taskIdFor(release.name, release.body, release.tag_name),
    iteration: iterationFromText(release.tag_name) ?? iterationFromText(release.name),
    isRollback: /rollback|回滚|revert/i.test(text) ? 1 : 0,
    payload: JSON.stringify({ name: release.name, tag: release.tag_name, draft: !!release.draft, prerelease: !!release.prerelease }),
  }
}

async function runToDeployment(run) {
  const ci = runToCiRun(run)
  const status = ci.conclusion ?? ci.status
  return {
    repo: ci.repo,
    environment: deployEnvironment,
    version: ci.branch || (ci.commitSha ? ci.commitSha.slice(0, 7) : null),
    commitSha: ci.commitSha,
    status: String(status),
    startedAt: ci.startedAt,
    finishedAt: ci.finishedAt,
    htmlUrl: ci.htmlUrl,
    source: 'gitea-actions',
    externalId: `run:${ci.runId}`,
    taskId: ci.taskId,
    iteration: ci.iteration,
    isRollback: /rollback|回滚|revert/i.test(`${ci.workflow} ${ci.branch ?? ''}`) ? 1 : 0,
    payload: JSON.stringify({ workflow: ci.workflow, event: ci.event }),
  }
}

async function qedaApi(kind, name, params) {
  const res = await fetch(`${SERVER}/serve/zhongjunwen/team-sandbox/api/${kind}/${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': API_KEY },
    body: JSON.stringify({ params }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.success) {
    throw new Error(`${kind}/${name} HTTP ${res.status}: ${body?.error ?? res.statusText}`)
  }
  return body.data
}

async function main() {
  console.log(`仓库：${ref.owner}/${ref.repo}（${ref.base}）`)
  console.log(`同步窗口：最近 ${sinceDays} 天；模式：${apply ? '写入' : 'dry-run'}`)

  const [{ runs: runsRaw, truncated }, releasesRaw] = await Promise.all([listRuns(), listReleases()])
  const workflowFiles=new Map()
  for(const run of runsRaw){
    run.resolvedWorkflowName=await resolveWorkflowName(run,async(path,commit)=>{
      const key=commit+':'+path
      if(!workflowFiles.has(key))workflowFiles.set(key,giteaGet('/contents/'+path.split('/').map(encodeURIComponent).join('/')+'?ref='+commit).then(f=>{
        if(f.type!=='file'||f.encoding!=='base64')throw Error('CI_WORKFLOW_FILE_INVALID')
        return Buffer.from(f.content.replace(/\s/g,''),'base64').toString('utf8')
      }))
      return workflowFiles.get(key)
    })
  }
  if (truncated) {
    console.warn(`已达到 --max-runs ${maxRuns} 条上限，窗口内更早的 run 未同步；可缩小 --since-days 或调大 --max-runs。`)
  }
  const runs = runsRaw
    .filter((r) => {
      const ts = r.created_at || r.started_at
      return !ts || new Date(ts) >= since
    })
    .map(runToCiRun)

  const runDeployments = []
  for (const run of runsRaw) {
    const ts = run.created_at || run.started_at
    if (ts && new Date(ts) < since) continue
    if (deployRe.test(String(run.name ?? '')) || deployRe.test(String(run.display_title ?? ''))) {
      runDeployments.push(await runToDeployment(run))
    }
  }
  const releases = await Promise.all(
    releasesRaw
      .filter((r) => !r.created_at || new Date(r.created_at) >= releaseSince)
      .map(releaseToDeployment),
  )

  if (withCommitDates) {
    const unique = [...new Set([...runs, ...runDeployments, ...releases].map((x) => x.commitSha).filter(Boolean))]
    console.log(`查询 ${unique.length} 个 commit 时间…`)
    for (const sha of unique) await commitTime(sha)
    for (const x of [...runs, ...runDeployments, ...releases]) {
      x.commitAt = x.commitSha ? await commitTime(x.commitSha) : null
    }
  } else {
    for (const x of [...runs, ...runDeployments, ...releases]) x.commitAt = null
  }

  console.log(`CI runs：${runs.length}；deploy runs：${runDeployments.length}；releases：${releases.length}`)
  console.log('最近 CI：')
  for (const r of runs.slice(0, 5)) {
    console.log(`  ${r.startedAt?.slice(0, 16) ?? '—'}  ${r.workflow}  ${r.branch ?? '—'}  ${r.conclusion ?? r.status}  ${r.taskId ?? ''}`)
  }
  if (runDeployments.length > 0) {
    console.log('最近部署 workflow：')
    for (const d of runDeployments.slice(0, 5)) {
      console.log(`  ${d.finishedAt?.slice(0, 16) ?? '—'}  ${d.version ?? '—'}  ${d.status}  ${d.htmlUrl ?? ''}`)
    }
  }
  if (releases.length > 0) {
    console.log('最近 release：')
    for (const d of releases.slice(0, 5)) {
      console.log(`  ${d.finishedAt?.slice(0, 16) ?? '—'}  ${d.version ?? '—'}  ${d.status}  ${d.htmlUrl ?? ''}`)
    }
  }

  if (!apply) {
    console.log('dry-run：未写入。加 --apply 并配置 QEDAWORK_API_KEY 后写入。')
    return
  }

  const allDeployments = [...releases, ...runDeployments]
  if (runs.length > 0) {
    const written=await qedaApi('mutations', 'ci.upsert', { teamId, runs: JSON.stringify(runs) })
    if(written?.changes!==runs.length)throw new Error('CI_WRITE_NOT_AUTHORIZED_OR_INCOMPLETE')
    console.log(`已写入 ci_runs：${runs.length}`)
  }
  if (allDeployments.length > 0) {
    const written=await qedaApi('mutations', 'deployments.upsert', { teamId, deployments: JSON.stringify(allDeployments) })
    if(written?.changes!==allDeployments.length)throw new Error('DEPLOYMENT_WRITE_NOT_AUTHORIZED_OR_INCOMPLETE')
    console.log(`已写入 deployments：${allDeployments.length}`)
  }
}

main().catch((e) => {
  console.error(`同步失败：${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
})
