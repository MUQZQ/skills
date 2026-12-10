import {readTeamRow} from '../team-reader.mjs'
import {businessItem} from './devops-collaboration.mjs'
import {assertSddSource} from './sdd-source-policy.mjs'
import {qualifiedSddFact} from './sdd-business-reference.mjs'
import {writeSddFact,sameSddFacts} from './sdd-fact-writer.mjs'
import {createSddUserClient,userSddView} from './qedasdd-user.mjs'
import {fail} from './gitea-sync-common.mjs'
import {registerRequirement} from './requirement-registration.mjs'

export async function refreshUserSdd(api,teamId,itemId,{server,changeId,userClient,loadTeam=readTeamRow,apply=true}={}){
 for(let attempt=0;attempt<3;attempt++){
  const row=await loadTeam(api,teamId),data=JSON.parse(row.data),item=businessItem(data,itemId)
  server??=item.sdd?.server;changeId??=item.sdd?.changeId
  const config=await assertSddSource(api,teamId,server)
  const account=(await api('queries','workflow.identity',{})).row?.account
  let view=await userSddView(server,changeId,{userClient})
  const roleRequirement=view.devopsRequirement?.version===1
  if(apply&&(config.sddNativeLifecycle===true||roleRequirement)&&(roleRequirement||view.creationOrigin==='devops-baseline')&&view.devopsRegistration?.actorAccount===account){
   const f=(await api('queries','workflow.get',{teamId,itemId:item.id})).row,state=f?JSON.parse(f.state):null
   const allowed=Boolean(state?.appliedScope&&['implementing','archiving','pull-request','await-merge','await-ci','acceptance','await-release','completed'].includes(state.phase))
   if(allowed){
    const client=userClient??createSddUserClient(server)
    const advanced=await advanceExistingNativeStages(view,client,{changeId})
    if(advanced)view=await userSddView(server,changeId,{userClient:client})
   }
  }
  if(view.kind!=='project'&&!view.workflow.completed&&view.workflow.artifacts?.length&&view.workflow.artifacts.every(a=>a.ready===true)){
   const preflight=await (userClient??createSddUserClient(server))('/qedasdd/openspec',{change:changeId,action:'validate'})
   view.nativeArchiveReadiness=preflight.completion
  }
  const fact=await qualifiedSddFact(api,teamId,item,data,server,undefined,view,{mode:'user-api',account})
  if(sameSddFacts(item.sdd,fact))return {changed:false,sdd:item.sdd,view}
  if(!apply)return {changed:true,sdd:fact,view,dryRun:true}
  try{await writeSddFact(api,teamId,item.id,fact,{expectedProjectionRevision:item.sdd?.projectionRevision??0});return {changed:true,sdd:fact,view}}
  catch(error){if(error.code!=='SDD_FACT_CONFLICT')throw error}
 }
 fail('SDD_FACT_RETRY_PENDING')
}

/** Execute only the already-declared native stage edges. Never cross Archive;
 * project-native schemas are observed, not wrapped in the role stage machine. */
export async function advanceExistingNativeStages(initial,client,{changeId=initial.id}={}){
 if(initial.kind==='project'||!initial.workflow?.stages?.length)return false
 let view=initial,advanced=false
 for(let n=0;n<10;n++){
  const workflow=view.workflow,stages=workflow.stages
  const position=stages.findIndex(s=>s.id===workflow.current)
  if(!workflow.canAdvance||position<0||position>=stages.length-1)return advanced
  const stage=stages[position+1].id
  try{view=await client('/qedasdd/stage',{change:changeId,stage,revision:view.revision});advanced=true}
  catch(error){if(error.code==='SDD_USER_HTTP_409')return advanced;throw error}
 }
 fail('NATIVE_STAGE_PROGRESS_LIMIT')
}
export async function registerSdd(api,teamId,itemId,{server,userClient}={}){
 const policy=(await api('queries','workflow.policy',{teamId})).row
 const config=policy?JSON.parse(policy.config):{}
 server??=config.sddServerUrl
 await assertSddSource(api,teamId,server)
 const client=userClient??createSddUserClient(server)
 const registration=await client('/qedasdd/devops-register',{teamId,itemId})
 if(registration.requirementSource)await registerRequirement(api,teamId,itemId,{server,userClient:client})
 const refreshed=await refreshUserSdd(api,teamId,itemId,{server,changeId:registration.id,userClient:client})
 return {registration,...refreshed}
}
