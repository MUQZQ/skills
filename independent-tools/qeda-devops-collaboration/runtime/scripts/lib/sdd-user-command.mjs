import {options,fail} from './gitea-sync-common.mjs'
import {readTeamRow} from '../team-reader.mjs'
import {businessItem} from './devops-collaboration.mjs'
import {assertSddSource} from './sdd-source-policy.mjs'
import {checkExecution,linkedWork} from './execution-contract.mjs'
import {createSddUserClient,connectSddGrant,userSddView} from './qedasdd-user.mjs'
import {refreshUserSdd,registerSdd} from './sdd-registration.mjs'
import {saveSddConnection} from './sdd-connection.mjs'
import {firstRow,decodeFlow} from './business-events.mjs'
import {advanceBusiness} from './business-automation.mjs'
import {collectNativeSnapshot} from './native-observer.mjs'
import {readFileSync,writeFileSync} from 'node:fs'
import {importSpecInputs} from './spec-inputs.mjs'
import {requirementContext} from './requirement-registration.mjs'

export const sddUserActions=['sdd-context','sdd-register','sdd-handoff','sdd-check','sdd-archive','sdd-native-observe','sdd-import-spec']
export async function runSddUserCommand(api,action,args,deps={}){
 const opts=options(args),teamId=Number(opts.value('team-id')),apply=opts.flag('apply'),row=await (deps.loadTeam??readTeamRow)(api,teamId),data=JSON.parse(row.data),item=businessItem(data,opts.value('id'))
 const identity=firstRow(await api('queries','workflow.identity',{})),flow=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:item.id})))
 const materialOnly=['RR','IR'].includes(item.kind)
 if(linkedWork(item)&&!materialOnly)await checkExecution(api,teamId,item.id,{operation:action==='sdd-context'?'read':action==='sdd-native-observe'?'observe':action==='sdd-archive'?'archive':action==='sdd-register'?'prepare':'design',inputVersion:opts.value('input-version')})
 if(materialOnly&&!['sdd-context','sdd-handoff','sdd-check'].includes(action))fail('REQUIREMENT_DESIGN_OPERATION_ONLY')
 if(action==='sdd-register'){
  if(!apply)return {ok:true,dryRun:true,context:firstRow(await api('queries','workflow.sddContext',{teamId,itemId:item.id}))}
  const result=await (deps.register??registerSdd)(api,teamId,item.id)
  return {ok:true,registration:result.registration,sdd:result.sdd,advancement:await (deps.advance??advanceBusiness)(api,teamId)}
 }
 const materialContext=materialOnly?await requirementContext(api,teamId,item.id):null
 const link=materialOnly?{server:materialContext.requirementSdd?.server,changeId:materialContext.requirementSdd?.platformChangeId}:item.sdd
 if(!link?.changeId)fail('SDD_NOT_BOUND')
 const {server,changeId}=link
 await assertSddSource(api,teamId,server)
 const client=deps.userClient??createSddUserClient(server)
 let view
 try{view=await userSddView(server,changeId,{userClient:client})}
 catch(error){
  if(!linkedWork(item)||item.sdd.sourceKind!=='project'||error.code!=='NATIVE_PROJECT_NOT_FOUND')throw error
  const rebound=await client('/qedasdd/devops-register',{teamId,itemId:item.id})
  if(rebound.id!==changeId)fail('EXECUTION_BINDING_CHANGED_READ_AGAIN')
  view=await userSddView(server,changeId,{userClient:client})
 }
 if(view.observerAccount!==identity?.account)fail('SDD_USER_OBSERVATION_NOT_AUTHORIZED')
 if(view.kind==='project'){
  const source=flow?.state?.platformRequirements?await requirementContext(api,teamId,item.id):null
  const platformRequirement=source?.requirementSource?await client('/qedasdd/devops-requirement-context',{teamId,itemId:item.id}):null
  if(action==='sdd-import-spec')return importSpecInputs({projectRoot:opts.value('project-root'),changeName:opts.value('change'),repositoryUrl:view.repositoryUrl,teamId,itemId:item.id,businessKey:item.requirementKey??item.bugKey,source:platformRequirement?.requirementSource,planning:platformRequirement?.native,apply})
  if(action==='sdd-native-observe'){
   const snapshot=await (deps.collectNative??collectNativeSnapshot)({projectRoot:opts.value('project-root',undefined),changeName:opts.value('change',view.native?.changeName),repositoryUrl:item.externalIssue?.instanceUrl+'/'+item.externalIssue?.repository,vibeActive:opts.flag('vibe-active'),published:opts.flag('published'),verification:opts.flag('verification'),archiveBundle:opts.value('archive-bundle')?JSON.parse(readFileSync(opts.value('archive-bundle'),'utf8')):undefined})
   if(opts.value('output'))writeFileSync(opts.value('output'),JSON.stringify(snapshot,null,2))
   if(!apply)return {ok:true,dryRun:true,kind:'project',schema:snapshot.change?.schema,change:snapshot.change?.name,nativeState:snapshot.commands.apply?.result.state??snapshot.activity?.mode}
   const published=await client('/qedasdd/devops-native-observation',{id:changeId,itemId:item.id,expectedRevision:view.revision,snapshot})
   const refreshed=await refreshUserSdd(api,teamId,item.id,{userClient:client})
   return {ok:true,kind:'project',schema:published.native.schema,provenance:published.native.provenance,sdd:refreshed.sdd,advancement:await (deps.advance??advanceBusiness)(api,teamId)}
  }
  return {ok:true,kind:'project',delegateToProject:true,teamId,itemId:item.id,native:view.native,requirementSource:platformRequirement?.requirementSource??null,planning:platformRequirement?{id:platformRequirement.id,native:platformRequirement.native,instructions:platformRequirement.instructions}:null,business:{key:item.requirementKey??item.bugKey,title:item.title,design:item.design,acceptanceCriteria:item.acceptanceCriteria,workflow:flow},
   instructions:'先使用目标项目现有 QEDASDD 路由：读取实际 context/list，已有活动变更沿其原流程；按实时 status/instructions 执行原生操作。平台仅接收原生观测，不创建角色流程、额外制品、复核或完成判定。用 sdd-native-observe 回传实际项目状态。'}
 }
 if(['sdd-native-observe','sdd-import-spec'].includes(action))return {ok:true,skipped:true,reason:'EXISTING_ROLE_CHANGE_CONTINUES_ITS_ORIGINAL_SCHEMA',changeId}
 if(action==='sdd-context')return {ok:true,teamId,itemId:item.id,business:{key:item.requirementKey??item.bugKey,title:item.title,design:item.design,acceptanceCriteria:item.acceptanceCriteria,workflow:flow},change:{id:view.id,key:view.key,title:view.title,creationOrigin:view.creationOrigin,baseline:view.devopsRegistration,workflow:view.workflow},availableHandoffs:view.workflow?.handoffs??[]}
 if(action==='sdd-archive'){
  if(!apply)return {ok:true,dryRun:true,validation:await client('/qedasdd/openspec',{change:changeId,action:'validate'})}
  await refreshUserSdd(api,teamId,item.id,{userClient:client})
  await (deps.advance??advanceBusiness)(api,teamId)
  const current=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:item.id})))
  if(current?.state.nextAction?.action!=='complete-sdd-archive')fail('BUSINESS_VERIFICATION_REQUIRED_BEFORE_ARCHIVE')
  const permission=current.state.acceptanceReceipt
  // A business accept click alone is not native Achieve permission. Reuse an
  // explicit combined decision for this exact native closeout input set.
  if(permission?.authorizeArchive!==true||permission.actor!==identity?.account||!permission.nativeArchiveVersions?.length)return {ok:true,delegateToNativeAchieve:true,reason:'EXPLICIT_NATIVE_CLOSEOUT_AUTHORIZATION_REQUIRED'}
  const archived=await client('/qedasdd/openspec',{change:changeId,action:'archive',expectedArchiveFiles:permission.nativeArchiveVersions})
  const refreshed=await refreshUserSdd(api,teamId,item.id,{userClient:client})
  return {ok:true,archived,sdd:refreshed.sdd,advancement:await (deps.advance??advanceBusiness)(api,teamId)}
 }
 const role=opts.value('role',undefined)??view.workflow?.handoffs?.find(h=>h.paths?.length)?.role
 if(!role)fail('NO_READY_SDD_HANDOFF')
 if(materialOnly&&!['PM','BA','SE','UCD','TE'].includes(role))fail('REQUIREMENT_DESIGN_ROLE_ONLY')
 if(materialOnly&&role!=='PM'&&materialContext.designAuthorized!==true)fail('REQUIREMENT_BUSINESS_BASELINE_PENDING')
 if(!materialOnly&&item.sdd?.designFlowVersion===1&&role==='DevE')await checkExecution(api,teamId,item.id,{operation:'apply',inputVersion:opts.value('input-version')})
 if(action==='sdd-handoff'){
  if(!apply)return {ok:true,dryRun:true,changeId,role,handoff:view.workflow?.handoffs?.find(h=>h.role===role)}
  const grant=await client('/qedasdd/local-agent',{action:'handoff',change:changeId,role,review:opts.flag('review')})
  const connected=await (deps.connect??connectSddGrant)(server,grant,{review:opts.flag('review')})
  if(!opts.flag('review')&&!materialOnly)saveSddConnection(teamId,item.id,{server,taskId:connected.taskId,changeId})
  return {ok:true,server,changeId,role:connected.role,taskId:connected.taskId,credentialsHome:connected.credentialsHome,
   business:{teamId,itemId:item.id,key:item.requirementKey??item.bugKey,issue:item.externalIssue?.url??item.gitea?.url??item.url,workflow:flow},task:connected.task}
 }
 if(action==='sdd-check'){
  const path=opts.value('path',undefined)
  if(!apply)return {ok:true,dryRun:true,changeId,role,path}
  const checked=await client('/qedasdd/delivery-check',{change:changeId,role,local:true,...(path?{path}:{resumeLocal:true})})
  const review=checked.prompt?await (deps.connect??connectSddGrant)(server,checked,{review:true}):null
  const {prompt,...summary}=checked
  return {ok:true,check:summary,...(review?{independentReview:{server,taskId:review.taskId,credentialsHome:review.credentialsHome,task:review.task}}:{})}
 }
 fail('UNKNOWN_SDD_USER_ACTION')
}
