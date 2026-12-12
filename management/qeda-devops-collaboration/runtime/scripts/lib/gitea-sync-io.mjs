import { fail, SyncError, positiveInteger, verifiedRepository } from './gitea-sync-common.mjs'
import {assertCredentialOrigin} from './credential-origin.mjs'
import {platformCredential,resolveDeviceCredential} from '../../integrations/localapp/device-auth-client.mjs'

/** Fetch is injected in tests. Construction and import perform no IO. Never include response bodies in errors. */
export function createPlatformApi({ server, key, fetchImpl = globalThis.fetch, prGateKey }) {
  const base = new URL(server)
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) fail('INVALID_PLATFORM_URL')
  let identity
  const onIdentity=value=>{const next=JSON.stringify(value);if(identity!==undefined&&identity!==next)fail('LOCALAPP_IDENTITY_CHANGED');identity=next}
  return async (kind, name, params) => {
    let credential=await platformCredential(base.origin,{key,fetchImpl,onIdentity})
    const perform=()=>fetchImpl(`${server.replace(/\/+$/, '')}/serve/zhongjunwen/team-sandbox/api/${kind}/${encodeURIComponent(name)}`, {
      method: 'POST', redirect:'error', signal:AbortSignal.timeout(30000), headers: { 'Content-Type': 'application/json', ...(credential ? { 'X-API-Key': credential } : {}),...(prGateKey&&kind==='queries'&&name==='workflow.prGateTeam'?{'X-QEDA-PR-Gate':prGateKey}:{}) }, body: JSON.stringify({ params }),
    })
    let response=await perform()
    if(response.status===401&&!key&&!process.env.QEDAWORK_API_KEY&&credential?.startsWith('la_access_')){await resolveDeviceCredential(base.origin,{fetchImpl,forceRefresh:true});credential=await platformCredential(base.origin,{key,fetchImpl,onIdentity});response=await perform()}
    if (!response.ok) throw Object.assign(new SyncError(`PLATFORM_HTTP_${response.status}`),{status:response.status})
    const body = await response.json()
    if (body?.success !== true) fail('PLATFORM_OPERATION_FAILED')
    return body.data
  }
}

/** A full last page is not evidence of completion. Caps, repeated pages, and advertised missing pages fail closed. */
export async function listAllPages(getPage, { limit = 50, maxPages = 100 } = {}) {
  if (!positiveInteger(limit) || limit > 100 || !positiveInteger(maxPages)) fail('INVALID_PAGINATION_OPTIONS')
  const items = [], seen = new Set()
  let expectedTotal
  for (let page = 1; page <= maxPages; page++) {
    const { batch, headers } = await getPage(page, limit)
    if (!Array.isArray(batch) || batch.length > limit) fail('INVALID_SOURCE_PAGE')
    const totalHeader = headers?.get?.('x-total-count')
    if (totalHeader !== null && totalHeader !== undefined) {
      const total = Number(totalHeader)
      if (!Number.isSafeInteger(total) || total < 0 || (expectedTotal !== undefined && expectedTotal !== total)) fail('SOURCE_LIST_CHANGED')
      expectedTotal = total
    }
    for (const item of batch) {
      if (!positiveInteger(item?.id) || seen.has(item.id)) fail('INVALID_OR_REPEATED_SOURCE_ITEM')
      seen.add(item.id)
      items.push(item)
    }
    const next = /rel\s*=\s*["']?next\b/i.test(headers?.get?.('link') ?? '')
    const hasMore = String(headers?.get?.('x-hasmore') ?? '').toLowerCase() === 'true'
    if (expectedTotal !== undefined && items.length > expectedTotal) fail('SOURCE_LIST_CHANGED')
    if (batch.length < limit && !next && !hasMore) {
      if (expectedTotal !== undefined && items.length !== expectedTotal) fail('PAGINATION_INCOMPLETE')
      return items
    }
    if (!batch.length || page === maxPages) fail('PAGINATION_INCOMPLETE')
  }
  fail('PAGINATION_INCOMPLETE')
}

export function createGiteaSource(configured, { token = '', fetchImpl = globalThis.fetch, limit = 50, maxPages = 100 } = {}) {
  if(token)assertCredentialOrigin(configured.instanceUrl,'GITEA_ALLOWED_ORIGINS')
  const path = configured.repository.split('/').map(encodeURIComponent).join('/')
  const root = `${configured.instanceUrl}/api/v1/repos/${path}`
  async function request(suffix) {
    const response = await fetchImpl(`${root}${suffix}`, { redirect:'error', headers: { Accept: 'application/json', ...(token ? { Authorization: `token ${token}` } : {}) } })
    if (!response.ok) fail(`SOURCE_HTTP_${response.status}`)
    return response
  }
  async function list(endpoint, params) {
    return listAllPages(async (page, pageLimit) => {
      const response = await request(`/${endpoint}?${new URLSearchParams({ ...params, page: String(page), limit: String(pageLimit) })}`)
      return { batch: await response.json(), headers: response.headers }
    }, { limit, maxPages })
  }
  return {
    async currentUser(){
      const r=await fetchImpl(configured.instanceUrl+'/api/v1/user',{redirect:'error',headers:{Accept:'application/json',...(token?{Authorization:`token ${token}`}:{})},signal:AbortSignal.timeout(15000)})
      if(!r.ok)fail('GITEA_IDENTITY_NOT_VERIFIED')
      const user=await r.json();if(!positiveInteger(user.id)||typeof user.login!=='string'||!user.login)fail('GITEA_IDENTITY_NOT_VERIFIED')
      return {id:user.id,login:user.login}
    },
    async repository() { return verifiedRepository(configured, await (await request('')).json()) },
    async issues() {
      // Separate complete lists retain the established behavior of importing only open or already-known closed issues.
      const open = await list('issues', { state: 'open', type: 'issues' })
      const closed = await list('issues', { state: 'closed', type: 'issues' })
      const issues = [...open, ...closed].filter((issue) => !issue.pull_request)
      if (new Set(issues.map((i) => i.id)).size !== issues.length) fail('SOURCE_LIST_CHANGED')
      return issues
    },
    pulls: ({state='all'}={}) => list('pulls', { state }),
    async pull(number){if(!positiveInteger(number))fail('INVALID_PULL_NUMBER');return (await request('/pulls/'+number)).json()},
    releases:()=>list('releases',{}),
    async tag(name){if(typeof name!=='string'||!name)fail('INVALID_RELEASE_TAG');return (await request('/tags/'+encodeURIComponent(name))).json()},
    async commit(sha){if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha??''))fail('INVALID_COMMIT_SHA');return (await request('/git/commits/'+sha)).json()},
  }
}
