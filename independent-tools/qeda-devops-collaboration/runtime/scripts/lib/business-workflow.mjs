import {createHash} from 'node:crypto'
import {kindOf, nextRequirementKey, readinessFor} from '../../app/src/lib/requirementModel.ts'
import {approvedSddServer} from './sdd-source-policy.mjs'
import {nativeExecution,linkedWork,nativeInputSet} from './execution-contract.mjs'

export const versionOf=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
function canonical(value){
  if(Array.isArray(value))return value.map(canonical)
  if(!value||typeof value!=='object')return value
  return Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,canonical(value[key])]))
}
export const isBug=item=>Boolean(item.bugKey||item.sourceKey&&item.sourceState)
export const materialOf=item=>({...Object.fromEntries(['title','design','acceptanceCriteria','workload','priority','iteration','storyRole','storyActivity','storyValue','parentId','sourceChannel','requesterId','workflowProfile','workflowScope'].map(key=>[key,item[key]??null])),...(item.requirementHosting==='qedasdd-role-change'?{hasUI:item.hasUI??null}:{})})
const behaviorOf=item=>({...Object.fromEntries(['title','design','acceptanceCriteria','storyRole','storyActivity','storyValue','parentId','requesterId'].map(key=>[key,item[key]??null])),...(item.requirementHosting==='qedasdd-role-change'?{hasUI:item.hasUI??null}:{})})
const commitmentOf=item=>Object.fromEntries(['workload','priority','iteration'].map(key=>[key,item[key]??null]))
export function accountFor(data,id){
  if(!id)return null
  const member=(data.members??[]).find(m=>m.id===id||m.accountId===id||m.name===id)
  return member?.accountId??member?.name??id
}
export function specOf(item){
  const artifacts=(item.sdd?.artifacts??[]).filter(a=>a.kind==='spec'||a.id==='qeda-spec'||a.id==='spec'||isBug(item)&&a.id==='qeda-bug'||/\/specs\/.*\/spec\.md$/.test(a.path??''))
  if(!artifacts.length||artifacts.some(a=>!a.version))return null
  return versionOf({server:item.sdd.server,change:item.sdd.changeId,artifacts:artifacts.map(a=>({path:a.path,version:a.version})).sort((a,b)=>a.path.localeCompare(b.path)),...(item.sdd.designFlowVersion===1?{designInputs:item.sdd.designInputVersions}: {})})
}
const action=(phase,name,actor='agent',extra={})=>({phase,nextAction:{action:name,actor,requiresHuman:actor==='human',...extra}})
const attention=(phase,kind,scope,category='decision',reason=kind)=>({...action(phase,kind,'human'),attention:{category,reason,subjectVersion:scope}})
const latest=(receipts,id,kind,scope)=>receipts.filter(r=>r.item_id===id&&r.kind===kind&&r.subject_version===scope).at(-1)
const payload=r=>typeof r?.payload==='string'?JSON.parse(r.payload):r?.payload
function linked(data,item){
  const byId=new Map(data.tasks.map(t=>[t.id,t]))
  const ir=kindOf(item)==='IR'?item:byId.get(item.parentId)
  const rr=kindOf(item)==='RR'?item:ir&&byId.get(ir.parentId)
  return {ir:ir&&kindOf(ir)==='IR'?ir:null,rr:rr&&kindOf(rr)==='RR'?rr:null}
}
function ratDelegated(item,flow,policy,requester){
  const rule=policy.config?.simpleRatDelegation,scope=flow.options?.simpleScope??item.workflowScope
  if(!rule||!['requesters','sources','priorities'].every(key=>Array.isArray(rule[key]))||!Number.isFinite(rule.maxWorkload)||rule.maxWorkload<=0)return false
  return flow.profile==='simple'&&rule?.enabled===true&&rule.requesters?.includes(requester)
    &&rule.sources?.includes(item.sourceChannel)&&rule.priorities?.includes(item.priority)
    &&Number.isFinite(item.workload)&&item.workload>0&&item.workload<=rule.maxWorkload
    &&scope?.singlePoint===true&&['architectureChange','crossService','migration','publicApiChange'].every(key=>scope[key]===false)
}

/** Pure rules: only version-bound receipts may satisfy a human decision. */
export function evaluateItem({data,item,flow,flows,receipts,policy={revision:0,config:{}},ci=[],deployments=[],now=new Date().toISOString()}){
  const prior=flow.state??{},kind=isBug(item)?'BUG':kindOf(item),{ir,rr}=linked(data,item)
  let nativeOnly=nativeExecution(item)&&!prior.standardUpgrade
  const directUs=kind==='US'&&nativeExecution(item)
  const requester=flow.options?.requesterAccount??accountFor(data,(rr??ir??item).requesterId)??item.reporterLogin??null
  if(!nativeExecution(item)&&flow.profile==='simple'&&policy.config?.simpleRatDelegation?.enabled===true&&!ratDelegated(rr??item,rr?flows.get(rr.id)??flow:flow,policy,requester))flow={...flow,profile:'standard'}
  const developer=accountFor(data,item.assigneeId)
  const platformRequirements=(rr??item).platformRequirements===true
  const sourceFact=(rr??item).requirementSdd
  const snapshot=sourceFact?.latestSnapshot
  const draftSource=snapshot?.confirmable?{server:sourceFact.server,changeId:sourceFact.changeId,rootRef:sourceFact.rootRef,snapshotId:snapshot.id,version:snapshot.version,...(sourceFact.platformChangeId?{platformChangeId:sourceFact.platformChangeId}:{})}:null
  const requirementSource=kind==='IR'?(item.requirementSourceCandidate??prior.requirementSource??flows.get(rr?.id)?.state?.requirementSource??draftSource):kind==='US'?flows.get(ir?.id)?.state?.requirementSource:draftSource
  const currentMaterial=kind==='IR'?{...materialOf(item),parentRR:rr?materialOf(rr):null,...(platformRequirements?{requirementSource}: {})}:materialOf(item)
  const requirementVersion=versionOf(currentMaterial),specVersion=specOf(item)
  const behaviorVersion=versionOf(kind==='IR'?{...behaviorOf(item),parentRR:rr?behaviorOf(rr):null,...(platformRequirements?{requirementSource}: {})}:behaviorOf(item))
  const commitmentVersion=versionOf(commitmentOf(item))
  const parentState=ir?flows.get(ir.id)?.state:null
  const state={kind,requesterAccount:requester,developerAccount:developer,requirementVersion,behaviorVersion,commitmentVersion,currentMaterial,
    ...(platformRequirements?{platformRequirements,requirementSource}:{}),
    businessKey:item.requirementKey??item.bugKey??item.url,
    specArtifacts:(item.sdd?.artifacts??[]).filter(a=>a.id==='qeda-spec'||a.id==='spec'||isBug(item)&&a.id==='qeda-bug'||/\/specs\/.*\/spec\.md$/.test(a.path??'')).map(a=>({path:a.path,version:a.version,ready:a.ready===true})),
    sourceReferences:{issueUrl:item.externalIssue?.url??item.gitea?.url??item.url,sddServer:item.sdd?.server,changeId:item.sdd?.changeId,requirementChangeId:sourceFact?.platformChangeId},
    decisionScopes:{},baselineApproval:prior.baselineApproval,baselineVersion:prior.baselineVersion??null,baselineBehaviorVersion:prior.baselineBehaviorVersion??null,baseline:prior.baseline??null,
    appliedScope:prior.appliedScope??null,appliedCommitmentVersion:prior.appliedCommitmentVersion??null,specVersion,profile:prior.standardUpgrade?'standard':flow.profile??'standard',standardUpgrade:prior.standardUpgrade,
    acceptedFastMaterial:prior.acceptedFastMaterial,fastChangeApproval:prior.fastChangeApproval}
  const result=step=>({...state,...step})
  const receipt=(name,scope)=>{state.decisionScopes[name]=scope;return latest(receipts,item.id,name,scope)}
  if(flow.options?.removalRequested){
    const scope=versionOf({kind:'ccb',requirementVersion,applied:prior.appliedScope,baseline:prior.baselineVersion,removal:true,reason:flow.options.removalReason})
    const approved=receipt('ccb',scope)
    if(!approved)return result(attention('ccb','ccb',scope,'decision','CCB_REQUIRED_FOR_REMOVAL'))
    if(payload(approved).decision!=='approve')return result({...action('removal-rejected','revise-removal'),removal:true})
    return result({...action('cancelled','done','wait'),removal:true,cancelledBy:approved.actor,cancelledAt:approved.created_at})
  }
  if(kind==='RR'){
    if(platformRequirements&&!sourceFact)return result(action('clarifying','connect-requirement','system'))
    const scope=versionOf({kind:'rat',requirementVersion})
    const baselineExists=data.tasks.some(t=>t.kind==='IR'&&t.parentId===item.id&&flows.get(t.id)?.state?.baselineVersion)
    const retained=baselineExists?prior.rat:null
    const rat=retained?null:receipt('rat',scope),decision=payload(rat)?.decision
    const submission=receipts.find(r=>r.item_id===item.id&&r.kind==='submission'&&r.actor===requester)
    const original=payload(submission)?.task
    const sameSubmission=original&&['title','design','acceptanceCriteria','workload','priority','iteration','sourceChannel','workflowProfile','workflowScope'].every(key=>versionOf(item[key]??null)===versionOf(original[key]??null))
    let delegated=sameSubmission&&ratDelegated(item,flow,policy,requester)||(prior.rat?.policyRevision!==undefined&&prior.requirementVersion===requirementVersion)
    if(platformRequirements&&delegated&&!prior.rat){
      if(!draftSource)return result(action('clarifying','clarify-platform-requirement'))
      const scopeVersion=versionOf({kind:'scope',requirementVersion,requirementSource:draftSource,requester}),confirmed=receipt('scope',scopeVersion)
      if(!confirmed)return result(attention('clarifying','scope',scopeVersion))
      if(payload(confirmed).decision!=='confirm')return result(action('clarifying','clarify-platform-requirement'))
      state.requirementSource=draftSource;state.scopeConfirmation={actor:confirmed.actor,at:confirmed.created_at,requestId:confirmed.request_id,requirementSource:draftSource}
    }else if(platformRequirements&&prior.scopeConfirmation){state.scopeConfirmation=prior.scopeConfirmation;state.requirementSource=prior.requirementSource}
    if(!rat&&!delegated&&!retained)return result(attention('rat','rat',scope))
    if(rat&&decision!=='accept')return result({...action(decision==='hold'?'held':'returned','wait-for-resubmission','wait'),rat:{actor:rat.actor,at:rat.created_at,payload:payload(rat)}})
    const children=data.tasks.filter(t=>t.parentId===item.id&&t.kind==='IR')
    const allComplete=children.length>0&&children.every(t=>flows.get(t.id)?.state?.completed||flows.get(t.id)?.state?.phase==='cancelled')&&children.some(t=>flows.get(t.id)?.state?.completed)
    const ratActor=rat?.actor??prior.rat?.actor??`system:rat-delegation:${policy.revision}`
    const ratAt=rat?.created_at??prior.rat?.at??(item.decision==='accepted'&&item.decidedBy===ratActor?item.decidedAt:null)??now
    return result({...action('accepted',allComplete?'done':children.length?'await-ir-delivery':'ensure-ir',children.length?'wait':'system'),completed:allComplete,rat:retained??{actor:ratActor,at:ratAt,payload:payload(rat),policyRevision:delegated&&!rat?(prior.rat?.policyRevision??policy.revision):undefined}})
  }
  if(kind==='IR'){
    if(!rr||flows.get(rr.id)?.state?.phase!=='accepted')return result(action('await-rat','await-parent-rat','wait'))
    if(prior.baselineVersion&&prior.baselineVersion!==requirementVersion){
      const ccb=receipt('ccb',versionOf({kind:'ccb',before:prior.baselineVersion,after:requirementVersion}))
      if(!ccb)return result(attention('ccb','ccb',state.decisionScopes.ccb))
      if(payload(ccb).decision!=='approve')return result(action('change-returned','revise-change','agent'))
      state.baselineVersion=requirementVersion;state.baselineBehaviorVersion=behaviorVersion;state.baseline=currentMaterial;state.baselinedBy=ccb.actor;state.baselinedAt=ccb.created_at
      state.baselineApproval={kind:'ccb',requestId:ccb.request_id,subjectVersion:ccb.subject_version}
    }
    if(!state.baselineVersion){
      if(platformRequirements&&!requirementSource)return result(action('clarifying','clarify-platform-requirement'))
      const scope=versionOf({kind:'walkthrough',behaviorVersion,requester}),confirmed=receipt('walkthrough',scope)
      const missing=['design','acceptanceCriteria','iteration'].filter(key=>!String(item[key]??'').trim())
      if(!Number.isFinite(item.workload)||item.workload<=0)missing.push('workload')
      if(missing.length)return result({...action('clarifying','complete-requirement'),missing})
      if(!requester)return result(attention('configuration','missing-requester',scope,'exception','REQUESTER_NOT_CONFIGURED'))
      const submission=receipts.find(r=>r.item_id===rr.id&&r.kind==='submission'&&r.actor===requester)
      const submitted=payload(submission)?.task
      const reuseSubmission=flow.profile==='simple'&&policy.config?.simpleBaselineFromSubmission===true
        &&flows.get(rr.id)?.state?.rat?.policyRevision!==undefined&&payload(submission)?.confirmedScope===true
        &&['title','design','acceptanceCriteria','workload','priority','iteration'].every(key=>equalValue(item[key],submitted?.[key]))
      const scopeConfirmation=flows.get(rr.id)?.state?.scopeConfirmation
      const reusePlatformScope=platformRequirements&&flow.profile==='simple'&&policy.config?.simpleBaselineFromSubmission===true&&scopeConfirmation?.actor===requester&&equalValue(requirementSource,scopeConfirmation.requirementSource)&&['title','design','acceptanceCriteria','workload','priority','iteration'].every(key=>equalValue(item[key],submitted?.[key]))
      if(!confirmed&&!(platformRequirements?reusePlatformScope:reuseSubmission))return result(attention('walkthrough','walkthrough',scope))
      if(confirmed&&payload(confirmed).decision!=='confirm')return result(action('clarification-returned','clarify-requirement'))
      state.baselineVersion=requirementVersion;state.baselineBehaviorVersion=behaviorVersion;state.baseline=currentMaterial
      state.baselinedBy=confirmed?.actor??(reusePlatformScope?scopeConfirmation.actor:`system:submission-policy:${policy.revision}`);state.baselinedAt=confirmed?.created_at??scopeConfirmation?.at??submission.created_at
      if((reuseSubmission||reusePlatformScope)&&!confirmed)state.baselineOrigin={kind:reusePlatformScope?'platform-scope':'requester-submission',actor:submission.actor,requestId:scopeConfirmation?.requestId??submission.request_id,policyRevision:policy.revision}
    }
    const children=data.tasks.filter(t=>t.parentId===item.id&&t.kind==='US')
    const allComplete=children.length>0&&children.every(t=>['completed','cancelled'].includes(flows.get(t.id)?.state?.phase))&&children.some(t=>flows.get(t.id)?.state?.phase==='completed')
    return result({...action('baselined',allComplete?'done':children.length?'await-us-delivery':flow.profile==='simple'?'ensure-us':'decompose-us',children.length?'wait':flow.profile==='simple'?'system':'agent'),completed:allComplete,baselineVersion:state.baselineVersion,baseline:state.baseline,baselineOrigin:state.baselineOrigin??prior.baselineOrigin,baselinedBy:state.baselinedBy??prior.baselinedBy,baselinedAt:state.baselinedAt??prior.baselinedAt})
  }
  if(directUs){
    if(!item.fastUsAdmission?.actor||item.fastUsAdmission.revoked)return result(attention('configuration','repair-fast-admission',requirementVersion,'exception','FAST_US_ADMISSION_REQUIRED'))
    state.baselineVersion=prior.baselineVersion??item.fastUsAdmission.materialVersion
    state.baseline=prior.baseline??item.fastUsAdmission.material
    const accepted=prior.acceptedFastMaterial??item.fastUsAdmission.material??{},current=Object.fromEntries(Object.keys(accepted).map(k=>[k,item[k]??null]))
    state.acceptedFastMaterial=accepted
    if(prior.phase!=='completed'&&versionOf(current)!==versionOf(accepted)){
      const changedScope=versionOf({kind:'ccb',before:versionOf(accepted),after:versionOf(current),executionCycle:item.executionCycle??1}),approved=receipt('ccb',changedScope)
      if(!approved)return result(attention('ccb','ccb',changedScope,'decision','FAST_US_ADMITTED_SCOPE_CHANGED'))
      if(payload(approved).decision!=='approve')return result(action('change-returned','revise-change'))
      state.acceptedFastMaterial=current;state.fastChangeApproval={requestId:approved.request_id,subjectVersion:approved.subject_version,requirementVersion}
      state.baselineVersion=requirementVersion;state.baseline=currentMaterial
      const cap=policy.config?.fastUsDelegation??policy.config?.simpleRatDelegation
      if(!cap?.enabled||!cap.priorities?.includes(item.priority)||!Number.isFinite(item.workload)||item.workload>cap.maxWorkload){state.standardUpgrade=state.fastChangeApproval;state.profile='standard';nativeOnly=false}
    }
  }
  if(kind==='US'&&!directUs&&(!ir||!rr))return result(attention('configuration','repair-lineage',requirementVersion,'exception','MISSING_RR_IR_LINEAGE'))
  if(kind==='US'&&!directUs&&(!parentState?.baselineVersion||parentState.phase!=='baselined'))return result(action('await-baseline','await-ir-baseline','wait'))
  if(kind==='US'){
    const missing=['design','acceptanceCriteria'].filter(key=>!String(item[key]??'').trim())
    if(!Number.isFinite(item.workload)||item.workload<=0)missing.push('workload')
    if(missing.length)return result({...action('clarifying','complete-requirement'),missing})
  }
  const base=kind==='BUG'?behaviorVersion:directUs?item.fastUsAdmission.materialVersion:parentState.baselineBehaviorVersion??parentState.baselineVersion
  // Project QEDA owns semantic scope checking, schema upgrades and its Apply
  // permission. An observation/doc version change is not a new business CCB.
  const scopeVersion=versionOf({base,behaviorVersion,...(linkedWork(item)?{executionCycle:item.executionCycle??1}:{}),...(item.sdd?.sourceKind==='project'?{}:{specVersion})})
  if(item.releaseVersion){
    const repo=item.externalIssue??item.gitea??item
    const outcomes=deployments.filter(d=>d.source==='gitea-release'&&d.environment==='production'&&d.repo?.toLowerCase()===repo.repository?.toLowerCase()&&d.version===item.releaseVersion&&sameCiSource(d,{url:repo.url},repo.repository))
      .sort((a,b)=>String(b.finished_at??b.started_at??'').localeCompare(String(a.finished_at??a.started_at??'')))
    if(['rolled_back','rollback','partial_failure'].includes(outcomes[0]?.status))return {...prior,...state,...attention(outcomes[0].status==='partial_failure'?'release-partial':'rolled-back','repair-release',versionOf(outcomes[0]),'exception',outcomes[0].status==='partial_failure'?'RELEASE_PARTIAL_FAILURE':'RELEASE_ROLLED_BACK'),releaseOutcome:outcomes[0]}
  }
  if(prior.phase==='completed'){
    if(prior.requirementVersion!==requirementVersion||prior.specVersion!==specVersion)return {...prior,decisionScopes:{},...attention('completed','new-requirement',scopeVersion,'exception','DELIVERED_BASELINE_CHANGED')}
    const currentDelivery=versionOf({scopeVersion:prior.appliedScope,pulls:(item.pullRequests??[]).map(p=>({repository:p.repository,number:p.number,head:p.headSha,merge:p.mergeSha}))})
    if(prior.deliveryVersion!==currentDelivery)return {...prior,decisionScopes:{},...attention('completed','new-requirement',currentDelivery,'exception','DELIVERED_EXECUTION_CHANGED')}
    return {...prior,decisionScopes:{},attention:undefined,...action('completed','done','wait')}
  }
  if(item.sdd&&!approvedSddServer(policy.config,item.sdd.server))return result(attention('configuration','configure-sdd-source',scopeVersion,'exception','UNAPPROVED_SDD_SERVER'))
  const specReady=specVersion&&(item.sdd.artifacts??[]).filter(a=>a.id==='qeda-spec'||a.id==='spec'||isBug(item)&&a.id==='qeda-bug'||/\/specs\/.*\/spec\.md$/.test(a.path??'')).every(a=>a.ready===true)
  // A confirmed behavior baseline changing mid-development requires CCB, never another RAT.
  if(prior.appliedScope&&(prior.appliedScope!==scopeVersion||prior.appliedCommitmentVersion!==commitmentVersion)){
    if(prior.appliedScope!==scopeVersion&&!specReady&&item.sdd?.sourceKind!=='project')return result(action('specifying','complete-spec'))
    const parentApproval=parentState?.baselineApproval
    const inheritedCcb=platformRequirements&&prior.requirementVersion===requirementVersion&&prior.specVersion===specVersion&&prior.appliedCommitmentVersion===commitmentVersion&&prior.requirementSource?.version!==requirementSource?.version&&parentApproval?.kind==='ccb'&&receipts.some(r=>r.item_id===ir.id&&r.request_id===parentApproval.requestId&&r.subject_version===parentApproval.subjectVersion&&r.kind==='ccb'&&payload(r)?.decision==='approve')
    if(!inheritedCcb){
      const scope=versionOf({kind:'ccb',before:prior.appliedScope,after:scopeVersion,beforeCommitment:prior.appliedCommitmentVersion,afterCommitment:commitmentVersion})
      const carried=state.fastChangeApproval?.requirementVersion===requirementVersion?latest(receipts,item.id,'ccb',state.fastChangeApproval.subjectVersion):null
      const ccb=carried??receipt('ccb',scope)
      if(!ccb)return result(attention('ccb','ccb',scope))
      if(payload(ccb).decision!=='approve')return result(action('change-returned','revise-change'))
      state.scopeChangeApproval={requestId:ccb.request_id,subjectVersion:ccb.subject_version}
      if(directUs){state.baselineVersion=requirementVersion;state.baseline=currentMaterial;state.baselineApproval={kind:'ccb',...state.scopeChangeApproval}}
    }else state.inheritedCcb=parentApproval
  }
  const requestedIssue=flow.options?.bindingUrl,currentIssue=item.externalIssue?.url??item.gitea?.url??(isBug(item)?item.url:undefined)
  if(requestedIssue&&currentIssue!==requestedIssue){
    if(currentIssue)return result(attention('sync-conflict','resolve-sync-conflict',scopeVersion,'exception','ISSUE_BINDING_CONFLICT'))
    return result({...action('issue-binding','bind-existing-issue','system'),bindingUrl:requestedIssue})
  }
  if(item.externalIssue?.status==='conflict')return result(attention('sync-conflict','resolve-sync-conflict',scopeVersion,'exception',item.externalIssue.error??'ISSUE_CONFLICT'))
  if(item.sdd?.lastError)return result(attention('sdd-error','restore-sdd-connection',scopeVersion,'exception',item.sdd.lastError))
  if(!item.externalIssue?.issueId&&!item.gitea?.issueId&&!(isBug(item)&&item.issueId>0))return result(action('issue','sync-issue','system'))
  if(!item.sdd)return result(action('specifying','connect-sdd',policy.config?.sddAutomaticRegistration===true?'system':'agent'))
  if(directUs&&item.sdd.sourceKind==='project'&&item.sdd.native?.baselineVersion&&item.sdd.native.baselineVersion!==state.baselineVersion)return result(action('specifying','connect-sdd','system'))
  if(platformRequirements&&item.sdd.sourceKind==='project'&&item.sdd.native?.baselineVersion!==parentState?.baselineVersion)return result(action('specifying','connect-sdd','system'))
  const projectNative=item.sdd.sourceKind==='project'
  if(projectNative&&item.sdd.native?.entryMode==='VIBE_ACTIVE')return result(action('implementing','continue-project-native-workflow'))
  if(projectNative&&!item.sdd.native?.schema)return result(action('specifying','continue-project-native-route'))
  if(projectNative&&!item.sdd.native?.applyReady&&!item.sdd.completed)return result(action('specifying','continue-project-native-workflow'))
  if(!specReady&&!projectNative)return result(action('specifying','complete-spec'))
  if(item.sdd.designFlowVersion===1&&!item.sdd.designReady)return result(action('designing','complete-design'))
  const designArtifacts=projectNative?[]:(item.sdd.artifacts??[]).filter(a=>a.role==='SE'&&!/\/tasks\.md$/.test(a.path??'')||['qeda-module','qeda-architecture','qeda-design'].includes(a.id))
  state.designArtifacts=designArtifacts.map(a=>({path:a.path,version:a.version,ready:a.ready===true}))
  if(designArtifacts.some(a=>!a.version||a.ready!==true))return result(action('designing','complete-design'))
  const designVersion=projectNative?versionOf({schema:item.sdd.native.schema,inputs:nativeInputSet(item)}):versionOf(designArtifacts.map(a=>({path:a.path,version:a.version})).sort((a,b)=>a.path.localeCompare(b.path)))
  state.designVersion=designVersion
  const assessment=receipt('assessment',versionOf({kind:'assessment',specVersion,designVersion,base}))
  if(!assessment)return result(action('assessing','assess-architecture'))
  const risk=payload(assessment)
  if(directUs&&['architectureChange','crossService','migration','publicApiChange','businessBehaviorChange','securityChange'].some(key=>risk[key]===true)){
    if(!state.standardUpgrade&&!state.scopeChangeApproval){
      const upgradeScope=versionOf({kind:'ccb',scopeVersion,risk,upgrade:'fast-to-standard'}),approved=receipt('ccb',upgradeScope)
      if(!approved)return result(attention('scope-upgrade','ccb',upgradeScope,'decision','FAST_US_OUT_OF_BOUNDS'))
      if(payload(approved).decision!=='approve')return result(action('change-returned','revise-change'))
      state.standardUpgrade={requestId:approved.request_id,subjectVersion:approved.subject_version}
    }else state.standardUpgrade??=state.scopeChangeApproval
    nativeOnly=false;state.profile='standard'
  }
  if(['architectureChange','crossService','migration','publicApiChange'].some(key=>risk[key]===true))state.profile='standard'
  if(risk.architectureChange&&risk.internalDecisionUnresolved){
    state.profile='standard'
    const scope=versionOf({kind:'tmg',specVersion,designVersion,assessment:payload(assessment)}),tmg=receipt('tmg',scope)
    if(!tmg)return result(attention('tmg','tmg',scope))
    if(payload(tmg).decision!=='approve')return result(action('architecture-returned','revise-architecture'))
  }
  if(!nativeOnly){
    const reverseScope=versionOf({kind:'reverse',base,behaviorVersion,...(projectNative?linkedWork(item)?{nativeInputs:nativeInputSet(item)}:{}:{specVersion}),requester}),reverse=receipt('reverse',reverseScope)
    if(!requester)return result(attention('configuration','missing-requester',reverseScope,'exception','REQUESTER_NOT_CONFIGURED'))
    if(!reverse)return result(attention('reverse','reverse',reverseScope))
    if(payload(reverse).decision!=='confirm')return result(action('spec-returned','revise-spec'))
  }else state.nativeAuthorization={schema:item.sdd.native?.schema,inputVersion:versionOf(nativeInputSet(item)),inputs:nativeInputSet(item),applyState:item.sdd.native?.applyState,contract:'project-native'}
  state.appliedScope=scopeVersion
  state.appliedCommitmentVersion=commitmentVersion
  const verificationScope=versionOf({kind:'verification',scopeVersion,...(linkedWork(item)?{nativeInputs:nativeInputSet(item)}:{})})
  const verification=receipt('verification',verificationScope)
  if(!verification)return result(action('implementing','apply-and-verify'))
  const proof=payload(verification)
  if(proof.passed!==true)return result(attention('verification-failed','fix-verification',verificationScope,'exception','VERIFICATION_FAILED'))
  const nativeArchiveAfterAcceptance=!projectNative&&policy.config?.sddNativeLifecycle===true
  if(!item.sdd.completed&&!nativeArchiveAfterAcceptance)return result(action('archiving',projectNative?'continue-project-native-workflow':'complete-sdd-archive'))
  if(nativeArchiveAfterAcceptance&&!item.sdd.completed&&item.sdd.archiveReady!==true)return result(action('archiving','complete-native-closeout'))
  const executionRepo=item.externalIssue??item.gitea??item
  const sourceFailed=['pulls','managed-pulls','managed-delivery'].map(kind=>(data.syncHealth??[]).filter(h=>h.kind===kind&&h.instanceUrl===executionRepo.instanceUrl&&h.repository?.toLowerCase()===executionRepo.repository?.toLowerCase()).sort((a,b)=>String(b.attemptedAt).localeCompare(String(a.attemptedAt)))[0]).filter(Boolean)
  const pullHealth=sourceFailed.filter(h=>['pulls','managed-pulls'].includes(h.kind)).sort((a,b)=>String(b.attemptedAt).localeCompare(String(a.attemptedAt)))[0]
  if(pullHealth?.status==='error'||sourceFailed.some(h=>h.kind==='managed-delivery'&&h.status==='error'))return result(attention('execution-source-error','restore-execution-source',scopeVersion,'exception','EXECUTION_SOURCE_UNAVAILABLE'))
  const pulls=item.pullRequests??[]
  if(!pulls.length)return result(action('pull-request','submit-pr'))
  if(pulls.some(pr=>pr.closed&&!pr.merged))return result(attention('pr-rejected','resolve-pr',versionOf(pulls),'exception','PR_CLOSED_WITHOUT_MERGE'))
  if(pulls.some(pr=>!pr.merged))return result(action('await-merge','await-pr-merge','wait'))
  const shas=pulls.map(pr=>pr.headSha)
  if(shas.some(sha=>!sha||!proof.commits?.includes(sha)))return result(action('verifying','verify-current-pr-head'))
  // CI facts are exact-commit and explicit workflow scoped. Old/other-repository successes do not pass.
  const required=policy.config?.requiredCiWorkflows
  if(!Array.isArray(required)||!required.length)return result(attention('configuration','configure-ci',scopeVersion,'exception','REQUIRED_CI_WORKFLOWS_NOT_CONFIGURED'))
  for(const pr of pulls){
    const repository=item.externalIssue?.repository??item.gitea?.repository??item.repository
    for(const workflow of required){
      const run=ci.filter(r=>r.repo?.toLowerCase()===repository?.toLowerCase()&&r.commit_sha===pr.headSha&&r.workflow===workflow&&sameCiSource(r,pr,repository)).sort((a,b)=>String(b.started_at??b.finished_at).localeCompare(String(a.started_at??a.finished_at)))[0]
      if(!run)return result(action('await-ci','await-ci','wait'))
      const status=String(run.conclusion??run.status).toLowerCase()
      if(['queued','waiting','running','pending','in_progress','requested'].includes(status))return result(action('await-ci','await-ci','wait'))
      if(status!=='success')return result(attention('ci-failed','fix-ci',versionOf({run,scopeVersion}),'exception','CI_FAILED'))
    }
  }
  const deliveryVersion=versionOf({scopeVersion,pulls:pulls.map(p=>({repository:p.repository,number:p.number,head:p.headSha,merge:p.mergeSha}))})
  const acceptScope=versionOf({kind:'acceptance',deliveryVersion,requester}),acceptance=receipt('acceptance',acceptScope)
  state.deliveryVersion=deliveryVersion;state.deliveryHeads=shas;state.acceptanceVersion=acceptScope
  state.deliveryCandidates=pulls.map(p=>({repository:p.repository,number:p.number,url:p.url,head:p.headSha,merge:p.mergeSha}))
  if(!nativeOnly){
    if(!acceptance)return result(attention('acceptance','acceptance',acceptScope))
    if(payload(acceptance).decision!=='accept')return result(action('acceptance-returned','fix-acceptance'))
    state.acceptanceReceipt={requestId:acceptance.request_id,actor:acceptance.actor,authorizeArchive:payload(acceptance).authorizeArchive===true,nativeArchiveVersions:payload(acceptance).nativeArchiveVersions??[]}
  }else{
    if(!item.sdd.serverVerifiedCompletion||!item.sdd.completed||projectNative&&item.sdd.native?.provenance!=='git-and-project-ci')return result(action('archiving',projectNative?'continue-project-native-workflow':'complete-sdd-archive'))
    state.nativeAcceptanceVerified=true
    state.acceptanceMode='project-native'
  }
  if(nativeArchiveAfterAcceptance&&!item.sdd.completed)return result(action('archiving','complete-sdd-archive'))
  if(item.releaseSyncError?.deliveryVersion===deliveryVersion)return result(attention('release-registration-error','repair-release-evidence',deliveryVersion,'exception',item.releaseSyncError.code))
  const registered=(data.releaseRegistrations??[]).some(r=>r.taskIds?.includes(item.id)&&(r.executionCycles?.[item.id]??1)===(item.executionCycle??1)&&r.releaseVersion&&r.releasedAt
    &&r.evidence?.associations?.some(a=>a.taskId===item.id&&shas.every(sha=>a.commits?.includes(sha))))
  const deployed=pulls.every(pr=>deployments.some(d=>d.source==='gitea-release'&&d.environment==='production'&&d.status==='success'&&d.repo?.toLowerCase()===pr.repository?.toLowerCase()&&[pr.headSha,pr.mergeSha].includes(d.commit_sha)&&sameCiSource(d,pr,pr.repository)))
  const released=registered||(policy.config?.automaticReleaseRegistration!==true&&deployed)
  return result(released?action('completed','done','wait'):action('await-release','await-release','wait'))
}
function sameCiSource(run,pr,repository){
  try{const a=new URL(run.html_url),b=new URL(pr.url);return a.origin===b.origin&&a.pathname.toLowerCase().startsWith('/'+repository.toLowerCase()+'/')}catch{return false}
}
function equalValue(a,b){return JSON.stringify(a??null)===JSON.stringify(b??null)}

/** System-only data projection; existing IDs and explicit Issue mappings are retained. */
export function projectAutomaticData(data,flows,now){
  const tasks=data.tasks.map(item=>({...item})),pool=data.stages?.find(s=>s.isPool)
  let changed=false
  const addChild=(parent,kind,overrides={})=>{
    if(tasks.some(t=>t.parentId===parent.id&&kindOf(t)===kind))return
    const id=`workflow-${kind.toLowerCase()}:${parent.id}`
    if(flows.has(id))return
    if(tasks.some(t=>t.id===id))return
    tasks.push({id,kind,parentId:parent.id,requirementKey:nextRequirementKey(tasks,kind,new Date(now),data.businessKeyCounters),title:parent.title,
      stageId:pool?.id??parent.stageId,assigneeId:parent.assigneeId??parent.recipientId??null,priority:parent.priority??'P2',tags:[],dueDate:parent.expectedAt??null,
      progress:0,workload:parent.workload??0,design:parent.design??'',acceptanceCriteria:parent.acceptanceCriteria??'',reviewStatus:kind==='US'?'passed':'pending',
      reviewedBy:kind==='US'?'system:ir-baseline:'+parent.id:undefined,reviewNote:kind==='US'?'沿用已确认的 IR 基线；Apply 仍须反串讲确认当前 Spec':undefined,reviewedAt:kind==='US'?parent.committedAt:undefined,note:'',createdAt:now,iteration:parent.iteration??null,legacySource:false,
      requesterId:parent.requesterId,storyRole:parent.storyRole,storyActivity:parent.storyActivity,storyValue:parent.storyValue,workflowManaged:true,workflowProfile:parent.workflowProfile,
      ...(parent.linkageVersion?{linkageVersion:parent.linkageVersion}:{}),
      ...(parent.gitea?{gitea:parent.gitea,externalIssue:{...parent.gitea,status:'synced',projectionMode:'reference'}}:{}),
      ...overrides,
    })
    changed=true
  }
  for(const item of tasks.slice()){
    const itemFlow=flows.get(item.id),state=itemFlow?.enabled?itemFlow.state:undefined
    if(!state)continue
    if(!item.workflowManaged||item.workflowPhase!==state.phase){item.workflowManaged=true;item.workflowPhase=state.phase;changed=true}
    if(state.kind==='RR'&&['held','returned'].includes(state.phase)&&item.decision!==state.phase){Object.assign(item,{decision:state.phase,decisionNote:state.rat?.payload?.note??'',decidedBy:state.rat?.actor,decidedAt:state.rat?.at,requirementStatus:state.phase});changed=true}
    if(state.phase==='cancelled'){
      if(!item.workflowCancelled){Object.assign(item,{workflowCancelled:true,requirementStatus:'cancelled',stageId:pool?.id??item.stageId,progress:0,reviewStatus:'pending',blockedReason:'已通过 CCB 取消，保留原需求与关联记录'});changed=true}
      continue
    }
    if(state.kind==='RR'&&state.phase==='accepted'){
      const rat=state.rat
      if(item.decision!=='accepted'||item.decidedBy!==rat.actor||item.decidedAt!==rat.at){Object.assign(item,{decision:'accepted',decisionNote:rat.payload?.note??'按已授权规则接纳',decidedBy:rat.actor,decidedAt:rat.at,requirementStatus:'planning'});changed=true}
      addChild(item,'IR',{workload:rat.payload?.workload??item.workload??0,priority:rat.payload?.priority??item.priority??'P2'})
      if(state.completed&&item.requirementStatus!=='closed'){item.requirementStatus='closed';changed=true}
      if(!state.completed&&item.requirementStatus==='closed'){item.requirementStatus='planning';changed=true}
    }
    if(state.kind==='IR'&&state.phase==='baselined'){
      if(item.committedAt!==state.baselinedAt||item.committedBy!==state.baselinedBy||item.reviewStatus!=='passed'){Object.assign(item,{committedAt:state.baselinedAt,committedBy:state.baselinedBy,reviewStatus:'passed',reviewedBy:state.baselinedBy,reviewedAt:state.baselinedAt});changed=true}
      if(state.profile==='simple')addChild(item,'US')
      if(state.completed&&item.requirementStatus!=='done'){item.requirementStatus='done';changed=true}
      if(!state.completed&&item.requirementStatus==='done'){item.requirementStatus='planning';changed=true}
    }
    if(state.kind==='US'&&state.phase==='issue'&&pool&&item.stageId===pool.id&&readinessFor(item).missing.length===0){
      const first=data.stages.find(s=>!s.isPool&&!s.isDone)
      if(first){item.stageId=first.id;changed=true}
    }
    if(state.kind==='US'&&!['completed','await-release'].includes(state.phase)&&data.stages?.find(s=>s.id===item.stageId)?.isDone){
      const first=data.stages.find(s=>!s.isPool&&!s.isDone)
      if(first){item.stageId=first.id;item.progress=0;changed=true}
    }
    if(state.phase==='completed'||state.phase==='await-release'){
      const done=data.stages?.find(s=>s.isDone)
      const status=state.phase==='completed'?'done':linkedWork(item)?'await-release':item.requirementStatus??'done'
      if(done&&(item.stageId!==done.id||item.requirementStatus!==status||item.deliveryStatus!==state.phase)){Object.assign(item,{stageId:done.id,progress:100,requirementStatus:status,deliveryStatus:state.phase});changed=true}
    }
    if(['rolled-back','release-partial'].includes(state.phase)&&item.deliveryStatus!==state.phase){item.deliveryStatus=state.phase;item.requirementStatus='await-release';changed=true}
  }
  const bugs=(data.bugs??[]).map(item=>{
    const phase=flows.get(item.id)?.state?.phase
    if(phase==='cancelled'&&!item.workflowCancelled){changed=true;return {...item,workflowCancelled:true,status:'closed'}}
    if(phase==='completed'&&(item.status!=='closed'||item.deliveryStatus!==phase)){changed=true;return {...item,status:'closed',deliveryStatus:phase}}
    const waitingStatus=linkedWork(item)&&item.status!=='closed'?'acceptance':item.status
    if(phase==='await-release'&&(item.status!==waitingStatus||item.deliveryStatus!==phase)){changed=true;return {...item,status:waitingStatus,deliveryStatus:phase}}
    if(['rolled-back','release-partial'].includes(phase)&&item.deliveryStatus!==phase){changed=true;return {...item,deliveryStatus:phase}}
    return item
  })
  return {data:changed?{...data,tasks,bugs}:data,changed}
}
