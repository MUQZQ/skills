import {readFileSync} from 'node:fs'
import {options,teamNumber,fail} from './gitea-sync-common.mjs'
import {businessItem} from './devops-collaboration.mjs'
import {readTeamRow} from '../team-reader.mjs'
import {registerRequirement,requirementClient,requirementContext,recordRequirementFact} from './requirement-registration.mjs'
import {advanceBusiness} from './business-automation.mjs'

export const requirementActions=['requirement-context','requirement-register','requirement-file','requirement-capture','adopt-requirement-source']
export async function runRequirementCommand(api,action,args,deps={}){
 const opts=options(args),teamId=teamNumber(opts.value('team-id')),apply=opts.flag('apply'),row=await (deps.loadTeam??readTeamRow)(api,teamId),item=businessItem(JSON.parse(row.data),opts.value('id')),body={teamId,itemId:item.id}
 if(action==='adopt-requirement-source'){
  const ctx=await requirementContext(api,teamId,item.id)
  if(!apply)return {ok:true,dryRun:true,candidate:ctx.requirementSdd?.latestSnapshot,current:ctx.requirementSource}
  const result=await api('mutations','workflow.adoptRequirementSource',{...body,expectedRevision:row.revision,snapshotId:opts.value('snapshot-id')})
  if(result.changes!==1)fail('REQUIREMENT_ADOPTION_CONFLICT')
  return {ok:true,advancement:await (deps.advance??advanceBusiness)(api,teamId)}
 }
 const {server,client}=await requirementClient(api,teamId,deps)
 if(action==='requirement-register')return apply?{ok:true,requirement:await registerRequirement(api,teamId,item.id,{server,userClient:client,changeId:opts.value('change-id'),expectedChangeRevision:opts.value('change-revision')===undefined?undefined:Number(opts.value('change-revision'))})}:{ok:true,dryRun:true,business:await requirementContext(api,teamId,item.id)}
 if(action==='requirement-file'){
  if(!opts.value('path'))fail('REQUIREMENT_PATH_REQUIRED')
  if(!opts.value('file')){
   const task=await client('/qedasdd/devops-requirement-context',body)
   return {ok:true,file:task.native.files.find(f=>f.path===opts.value('path')||f.path.endsWith('/'+opts.value('path')))??{path:opts.value('path'),text:null,version:null}}
  }
  const version=opts.value('file-version');if(version===undefined)fail('REQUIREMENT_READ_VERSION_REQUIRED')
  const input={...body,path:opts.value('path'),text:readFileSync(opts.value('file'),'utf8'),version:version==='null'?null:version}
  if(!apply)return {ok:true,dryRun:true,path:input.path,version:input.version}
  const written=await client('/qedasdd/devops-requirement-file',input)
  const view=await client('/qedasdd/devops-requirement-capture',body)
  await recordRequirementFact(api,teamId,item.id,view,server)
  return {ok:true,written,snapshot:view.latestSnapshot,advancement:await (deps.advance??advanceBusiness)(api,teamId)}
 }
 if(action==='requirement-capture'){
  if(!apply)return {ok:true,dryRun:true,business:await requirementContext(api,teamId,item.id)}
  const view=await client('/qedasdd/devops-requirement-capture',body);await recordRequirementFact(api,teamId,item.id,view,server)
  return {ok:true,requirement:view,advancement:await (deps.advance??advanceBusiness)(api,teamId)}
 }
 return {ok:true,requirement:await client('/qedasdd/devops-requirement-context',body)}
}
