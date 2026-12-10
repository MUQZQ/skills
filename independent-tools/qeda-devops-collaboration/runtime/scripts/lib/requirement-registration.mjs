import {createSddUserClient} from './qedasdd-user.mjs'
import {assertSddSource} from './sdd-source-policy.mjs'
import {firstRow} from './business-events.mjs'
import {fail} from './gitea-sync-common.mjs'

export async function requirementClient(api,teamId,{server,userClient}={}){
 const policy=firstRow(await api('queries','workflow.policy',{teamId}))
 server??=policy?JSON.parse(policy.config).sddServerUrl:undefined
 await assertSddSource(api,teamId,server)
 return {server,client:userClient??createSddUserClient(server)}
}
export async function requirementContext(api,teamId,itemId){
 const result=firstRow(await api('queries','workflow.requirementContext',{teamId,itemId}))
 return typeof result.context==='string'?JSON.parse(result.context):result.context
}
export async function recordRequirementFact(api,teamId,itemId,view,server){
 for(let n=0;n<3;n++){
  const ctx=await requirementContext(api,teamId,itemId),old=ctx.requirementSdd
  const fact={server,changeId:view.id,rootRef:view.rootRef,key:view.key,latestSnapshot:view.latestSnapshot??null,related:view.related,platformRevision:view.revision,...(view.platformChangeId?{platformChangeId:view.platformChangeId,schema:view.schema}:{})}
  if(old&&Object.keys(fact).every(k=>JSON.stringify(old[k])===JSON.stringify(fact[k])))return old
  try{const result=await api('mutations','workflow.setRequirementSddFact',{teamId,itemId,fact:JSON.stringify(fact),expectedProjectionRevision:old?.projectionRevision??0});if(result.changes===1)return fact}
  catch(error){if(!['PLATFORM_HTTP_409','WORKFLOW_PERMISSION_OR_VERSION_REJECTED'].includes(error.code))throw error}
 }
 fail('REQUIREMENT_FACT_RETRY_PENDING')
}
export async function registerRequirement(api,teamId,itemId,options={}){
 const {server,client}=await requirementClient(api,teamId,options)
 const view=await client('/qedasdd/devops-requirement-register',{teamId,itemId,...(options.changeId?{changeId:options.changeId,expectedChangeRevision:options.expectedChangeRevision}:{})})
 await recordRequirementFact(api,teamId,itemId,view,server)
 return view
}
