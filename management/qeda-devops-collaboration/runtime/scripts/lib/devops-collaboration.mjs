import { kindOf, readinessFor } from '../../app/src/lib/requirementModel.ts'
import { fail, parseRepository } from './gitea-sync-common.mjs'
import { matchesExistingTask, snapshotForIssue } from '../sync-gitea-to-team.mjs'
import { markerFor, readMarker } from './gitea-marker.mjs'

export function businessItem(data, key) {
  const matches=[...(data.tasks??[]),...(data.bugs??[])].filter(item=>item.id===key||item.requirementKey===key||item.bugKey===key)
  if(matches.length!==1)fail(matches.length?'BUSINESS_ID_AMBIGUOUS':'BUSINESS_ITEM_NOT_FOUND')
  return matches[0]
}
export function replaceBusinessItem(data, item, next) {
  return { ...data, ...((data.bugs??[]).includes(item)
    ? {bugs:data.bugs.map(x=>x===item?next:x)}
    : {tasks:data.tasks.map(x=>x===item?next:x)}) }
}
const isBugItem=item=>Boolean(item.bugKey||item.sourceKey&&item.sourceState)
const businessReference=item=>item.requirementKey??item.bugKey??item.url??item.gitea?.url

/** Binding reuses an existing Issue. It never calls Gitea create/update or changes business state. */
export function bindExistingIssue(data,item,issue,ref,teamId,now=new Date().toISOString()) {
  const isBug=isBugItem(item)
  if(!isBug&&kindOf(item)!=='US')fail('ONLY_US_OR_BUG_CAN_BIND_ISSUE')
  for(const other of [...(data.tasks??[]),...(data.bugs??[])]) {
    if(other===item)continue
    const source=other.gitea??(other.sourceKey?{...other,repositoryId:other.repositoryId??ref.repositoryId}:undefined)
    if(matchesExistingTask({...other,gitea:source},issue,ref))fail('ISSUE_ALREADY_BOUND')
  }
  const current=item.externalIssue??item.gitea??(isBug?item:undefined)
  if(current?.issueId&&!(current.instanceUrl===ref.instanceUrl&&current.issueId===issue.id
    &&parseRepository(`${current.instanceUrl}/${current.repository}`).repository.toLowerCase()===ref.repository.toLowerCase()))fail('ISSUE_BINDING_CONFLICT')
  const key=item.requirementKey??item.bugKey
  if(!key&&!isBug)fail('MISSING_BUSINESS_KEY')
  const marker=readMarker(issue.body)
  if(marker&&(marker.teamId!==teamId||marker.platformId!==key))fail('MARKER_CONFLICT')
  const snapshot=snapshotForIssue(ref,issue,now)
  const next={...item,...(isBug?{
    sourceKey:snapshot.sourceKey,instanceUrl:ref.instanceUrl,repository:ref.repository,repositoryId:ref.repositoryId,
    issueId:issue.id,number:issue.number,url:issue.html_url,sourceState:issue.state,
  }:{gitea:snapshot}),externalIssue:{
    ...item.externalIssue,instanceUrl:ref.instanceUrl,repository:ref.repository,repositoryId:ref.repositoryId,
    issueId:issue.id,number:issue.number,url:issue.html_url,...(key?{marker:markerFor(teamId,key)}:{}),
    status:'synced',projectionMode:'reference',remoteUpdatedAt:issue.updated_at,
  }}
  return {...replaceBusinessItem(data,item,next),pendingIssues:(data.pendingIssues??[]).filter(x=>x.sourceKey!==snapshot.sourceKey)}
}

/** Only real task-channel output becomes an SDD fact; no prompt text is executed. */
export function sddFact(item,server,taskId,task,now=new Date().toISOString(),references) {
  if(!task||task.taskId!==taskId||typeof task.changeId!=='string'||!task.changeId||!task.workflow)fail('SDD_TASK_NOT_CONNECTED_TO_CHANGE')
  return projectSdd(item,server,task.changeId,task,{taskId,role:task.role},now,references)
}

export function sddUserFact(item,server,view,account,now=new Date().toISOString(),references){
  if(!view||typeof view.id!=='string'||!view.id||view.observerAccount!==account||!view.workflow)fail('SDD_USER_OBSERVATION_NOT_AUTHORIZED')
  return projectSdd(item,server,view.id,view,{observationMode:'user-api',observerAccount:account},now,references)
}
function projectSdd(item,server,changeId,task,observation,now,references){
  const key=businessReference(item)
  const matched=(references??[key]).filter(Boolean).some(ref=>new RegExp(`(^|[^A-Za-z0-9-])${ref.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}($|[^A-Za-z0-9-])`).test(String(task.sources??'')))
  if(!key||!matched)fail('SDD_BUSINESS_REFERENCE_MISSING')
  if(item.sdd&&(item.sdd.server!==server||item.sdd.changeId!==changeId))fail('SDD_BINDING_CONFLICT')
  const workflow=task.workflow
  if(item.linkageVersion==='linked-native-v1'&&task.kind==='project'&&(task.devopsRegistration?.executionCycle??1)!==(item.executionCycle??1))fail('EXECUTION_CYCLE_CHANGED')
  if(typeof workflow.completed!=='boolean'||!Array.isArray(workflow.artifacts))fail('INVALID_SDD_WORKFLOW')
  return {server,changeId,...observation,observedAt:now,
    ...(item.linkageVersion==='linked-native-v1'?{executionCycle:item.executionCycle??1}:{}),
    ...(task.kind==='project'?{sourceKind:'project',native:{baselineVersion:task.devopsRegistration?.baselineVersion,schema:task.native?.schema,changeName:task.native?.changeName,entryMode:task.native?.entryMode,applyReady:task.native?.applyReady===true,applyInputs:task.native?.applyInputs,applyState:task.native?.reportedApply?.state,provenance:task.native?.provenance,publicationCommit:task.native?.publicationCommit}}:{}),
    ...(task.devopsRequirement?.version===1?{designFlowVersion:1,designReady:workflow.artifacts.filter(a=>a.stage<=2).every(a=>a.ready===true),designInputVersions:workflow.artifacts.filter(a=>a.stage<=2).map(a=>({path:a.path,version:a.version})).sort((a,b)=>a.path.localeCompare(b.path))}:{}),
    businessReferences:[key],
    completed:workflow.completed&&task.archiveSyncPending!==true,canAdvance:workflow.canAdvance===true,stage:workflow.label,
    ...(task.nativeArchiveReadiness?{archiveReady:task.nativeArchiveReadiness.ready===true}:{}),
    taskProgress:workflow.taskProgress,baseline:Object.fromEntries(Object.entries(task.baseline??{}).map(([name,value])=>[name,{commit:value?.commit}])),
    artifacts:workflow.artifacts.map(a=>({id:a.id,kind:a.kind,role:a.role,path:a.path,version:a.version,status:a.status,ready:a.ready===true})),
    blockers:(workflow.blockers??[]).map(a=>({path:a.path,role:a.role,status:a.status}))}
}

/** Read-only guidance; this first release never manufactures approvals or advances business stages. */
export function collaborationContext(data,item) {
  const issue=item.externalIssue??item.gitea??(item.sourceKey?item:undefined)
  const missing=isBugItem(item)?[]:readinessFor(item).missing
  let nextAction
  if(!isBugItem(item)&&kindOf(item)!=='US')nextAction={action:'platform-requirement',requiresHuman:true,reason:'RR_IR_USE_PLATFORM_WORKFLOW'}
  else if(item.externalIssue?.status==='conflict')nextAction={action:'resolve-conflict',requiresHuman:true,reason:item.externalIssue.error}
  else if(missing.length)nextAction={action:'complete-requirement',requiresHuman:true,missing}
  else if(!issue?.issueId)nextAction={action:'sync',requiresHuman:false}
  else if(!item.sdd)nextAction={action:'connect-sdd',requiresHuman:false}
  else nextAction={action:'read-sdd-task',requiresHuman:false,taskId:item.sdd.taskId,server:item.sdd.server}
  return {id:item.id,businessKey:businessReference(item),title:item.title,
    issue:issue?.issueId?{instanceUrl:issue.instanceUrl,repository:issue.repository,issueId:issue.issueId,number:issue.number,url:issue.url}:null,
    parent:item.parentId?data.tasks.find(x=>x.id===item.parentId)?.requirementKey:null,
    stageId:item.stageId,status:item.status,reviewStatus:item.reviewStatus,sdd:item.sdd,nextAction}
}
