import {
  fail,
  positiveInteger,
  validateIssue,
  verifiedRepository,
} from './gitea-sync-common.mjs'
import { listAllPages } from './gitea-sync-io.mjs'
import {assertCredentialOrigin} from './credential-origin.mjs'

/**
 * Gitea 写客户端：默认只读；create/update 需要显式 token。
 * 响应体不进入错误信息，避免把凭据/敏感内容写进日志或健康度。
 */
export function createGiteaWriter(
  configured,
  { token = '', readToken = '', fetchImpl = globalThis.fetch, limit = 50, maxPages = 100 } = {},
) {
  if (!configured || typeof configured.instanceUrl !== 'string' || typeof configured.repository !== 'string') {
    fail('INVALID_REPOSITORY_URL')
  }
  if(token||readToken)assertCredentialOrigin(configured.instanceUrl,'GITEA_ALLOWED_ORIGINS')
  const path = configured.repository.split('/').map(encodeURIComponent).join('/')
  const root = `${configured.instanceUrl}/api/v1/repos/${path}`

  async function request(method, suffix, body) {
    const auth = method === 'GET' ? (readToken || token) : token
    const headers = { Accept: 'application/json' }
    if (auth) headers.Authorization = `token ${auth}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    let response
    try {
      response = await fetchImpl(`${root}${suffix}`, {
        method, headers, redirect:'error', signal: AbortSignal.timeout(30000),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    } catch {
      fail(method === 'GET' ? 'GITEA_READ_FAILED' : 'GITEA_WRITE_OUTCOME_UNKNOWN')
    }
    if (!response.ok) fail(method !== 'GET' && response.status >= 500 ? 'GITEA_WRITE_OUTCOME_UNKNOWN' : `GITEA_HTTP_${response.status}`)
    return response
  }

  async function listIssues() {
    const items = await listAllPages(async (page, pageLimit) => {
      const response = await request(
        'GET',
        `/issues?${new URLSearchParams({
          state: 'all',
          type: 'issues',
          page: String(page),
          limit: String(pageLimit),
        })}`,
      )
      return { batch: await response.json(), headers: response.headers }
    }, { limit, maxPages })
    return items.filter((issue) => !issue.pull_request)
  }

  return {
    async commitStatuses(sha) {
      if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha??''))fail('INVALID_COMMIT_SHA')
      return listAllPages(async(page,pageLimit)=>{const r=await request('GET',`/commits/${sha}/statuses?${new URLSearchParams({page:String(page),limit:String(pageLimit)})}`);return {batch:await r.json(),headers:r.headers}},{limit,maxPages})
    },
    async setCommitStatus(sha,{context,state,description,target_url}) {
      if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha??'')||typeof context!=='string'||!context||!['pending','success','error','failure'].includes(state)||typeof description!=='string'||description.length>255)fail('INVALID_COMMIT_STATUS')
      if(target_url){const u=new URL(target_url);if(u.protocol!=='https:'||u.username||u.password)fail('INVALID_STATUS_TARGET')}
      const r=await(await request('POST','/statuses/'+sha,{context,state,description,...(target_url?{target_url}:{})})).json()
      if(r.context!==context||r.status!==state)fail('GITEA_STATUS_NOT_VERIFIED')
      return r
    },
    async branchProtections(){return (await request('GET','/branch_protections')).json()},
    async requirePrWorkItemStatus(branch,{expected,context}){
      if(typeof branch!=='string'||!branch||branch.length>200||typeof context!=='string'||!context)fail('INVALID_BRANCH_PROTECTION')
      const rules=await(await request('GET','/branch_protections')).json(),before=rules.find(r=>(r.rule_name??r.branch_name)===branch)
      if(JSON.stringify(before??null)!==JSON.stringify(expected??null))fail('BRANCH_PROTECTION_CHANGED')
      const overlaps=rules.some(r=>{const name=r.rule_name??r.branch_name??'';if(name===branch||!/[?*\[]/.test(name))return false;if(name.includes('['))return true;const pattern=name.replace(/[.+^${}()|\\]/g,'\\$&').replaceAll('*','.*').replaceAll('?','.');return new RegExp('^'+pattern+'$').test(branch)})
      if(overlaps)fail('WILDCARD_BRANCH_PROTECTION_REQUIRES_REVIEW')
      // Append only our required context. All other existing checks/settings survive.
      if(before?.enable_bypass_allowlist)fail('BRANCH_PROTECTION_BYPASS_REQUIRES_REVIEW')
      const fields={enable_status_check:true,block_admin_merge_override:true,status_check_contexts:[...new Set([...(before?.status_check_contexts??[]),context])]}
      if(before)await request('PATCH','/branch_protections/'+encodeURIComponent(branch),fields)
      else await request('POST','/branch_protections',{rule_name:branch,...fields,enable_push:false,block_admin_merge_override:true})
      const after=await(await request('GET','/branch_protections/'+encodeURIComponent(branch))).json()
      if(!after.enable_status_check||!after.status_check_contexts?.includes(context))fail('BRANCH_PROTECTION_NOT_VERIFIED')
      return after
    },
    async repository() {
      return verifiedRepository(configured, await (await request('GET', '')).json())
    },
    listIssues,
    async getIssue(number) {
      if (!positiveInteger(number)) fail('INVALID_ISSUE_NUMBER')
      const issue = await (await request('GET', `/issues/${number}`)).json()
      validateIssue(issue, configured)
      return issue
    },
    async createIssue({ title, body }) {
      if (typeof title !== 'string' || !title.trim()) fail('INVALID_ISSUE_TITLE')
      if (body !== undefined && typeof body !== 'string') fail('INVALID_ISSUE_BODY')
      const response = await request('POST', '/issues', { title: title.trim(), ...(body !== undefined ? { body } : {}) })
      try {
        const issue = await response.json()
        validateIssue(issue, configured)
        return issue
      } catch { fail('GITEA_WRITE_OUTCOME_UNKNOWN') }
    },
    async updateIssue(number, { title, body }) {
      if (!positiveInteger(number)) fail('INVALID_ISSUE_NUMBER')
      if (typeof title !== 'string' || !title.trim()) fail('INVALID_ISSUE_TITLE')
      if (body !== undefined && typeof body !== 'string') fail('INVALID_ISSUE_BODY')
      const issue = await (await request('PATCH', `/issues/${number}`, { title: title.trim(), ...(body !== undefined ? { body } : {}) })).json()
      validateIssue(issue, configured)
      return issue
    },
  }
}
