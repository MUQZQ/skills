import {randomUUID} from 'node:crypto'
import {fail} from './gitea-sync-common.mjs'
import {PR_WORK_ITEM_CONTEXT} from './pr-work-item-gate.mjs'

// Keep ownership until release is acknowledged. A transient 502 may arrive
// after the server acquired/released a lock; never abandon that run ID.
// This recovery applies only to the idempotent PR-status mutex, never Issues.
const pending=new WeakMap()
const running=new WeakMap()
const rowOf=r=>r?.row??r?.rows?.[0]
export async function withPrStatusLock(api,ref,teamId,operation){
 if(!ref.repository.endsWith('#'+PR_WORK_ITEM_CONTEXT))fail('PR_STATUS_LOCK_SCOPE_REQUIRED')
 let active=running.get(api);if(!active){active=new Set();running.set(api,active)}
 const scope=JSON.stringify([ref.instanceUrl,ref.repository.toLowerCase(),teamId])
 if(active.has(scope))fail('SYNC_BUSY')
 active.add(scope)
 try{return await withSession(api,ref,teamId,operation)}finally{active.delete(scope)}
}
async function withSession(api,ref,teamId,operation){
 let locks=pending.get(api);if(!locks){locks=new Map();pending.set(api,locks)}
 const scope=JSON.stringify([ref.instanceUrl,ref.repository.toLowerCase(),teamId]),prior=locks.get(scope)
 if(prior){
  const current=rowOf(await api('queries','sync_locks.get',prior))
  if(current?.run_id===prior.runId&&current.team_id===teamId){
   const released=await api('mutations','sync_locks.release',prior)
   if(released?.changes!==1)fail('PR_STATUS_LOCK_RELEASE_UNCONFIRMED')
  }
  // Missing means the previous release committed despite a lost response.
  // A different owner is never released, even when it looks old.
  locks.delete(scope)
 }
 const params={instanceUrl:ref.instanceUrl,repository:ref.repository.toLowerCase(),teamId,runId:randomUUID()}
 locks.set(scope,params)
 const acquired=await api('mutations','sync_locks.acquire',params)
 if(acquired?.changes===0){locks.delete(scope);fail('SYNC_BUSY')}
 if(acquired?.changes!==1)fail('SYNC_LOCK_UNAVAILABLE')
 try{return await operation()}finally{
  const released=await api('mutations','sync_locks.release',params)
  if(released?.changes!==1)fail('PR_STATUS_LOCK_RELEASE_UNCONFIRMED')
  locks.delete(scope)
 }
}
