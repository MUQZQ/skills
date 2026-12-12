import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {readTeamRow} from '../team-reader.mjs'
import {options,teamNumber,fail,equal,parseRepository} from './gitea-sync-common.mjs'
import {nextRequirementKey} from '../../app/src/lib/requirementModel.ts'
import {businessItem} from './devops-collaboration.mjs'
import {decodeFlow,firstRow} from './business-events.mjs'
import {advanceBusiness} from './business-automation.mjs'
import {recordDecision,HUMAN_DECISIONS,TECHNICAL_RECORDS} from './business-api.mjs'
import {personalItems} from './personal-items.mjs'
import {validateFastUs,checkExecution,LINKAGE_VERSION} from './execution-contract.mjs'
import {currentPlanningMonth,planningMonth} from '../../integrations/monthly-planning.mjs'

export const businessActions=['business-context','my-items','monthly-plan','confirm','assess','record-verification','enroll','advance','workflow-policy','notifications','create-rr','create-fast-us','start-fix-cycle','check-change','add-us','edit-requirement','propose-removal','release-gate']
const jsonFile=opts=>{const file=opts.value('file');if(!file)fail('BUSINESS_JSON_FILE_REQUIRED');return JSON.parse(readFileSync(file,'utf8'))}
const mustChange=(r,code)=>{if(r?.changes!==1)fail(code)}
export function validatePolicy(config){
  if(!config||typeof config!=='object'||Array.isArray(config))fail('INVALID_WORKFLOW_POLICY')
  if(Object.keys(config).some(key=>!['repositoryUrl','allowedRepositories','sddServerUrl','allowedSddServers','sddAutomaticRegistration','sddNativeLifecycle','sddDomainId','sddPlanningRepository','sddCategory','requiredCiWorkflows','simpleRatDelegation','simpleBaselineFromSubmission','reviewers','automaticReleaseRegistration','sddRequirementSpecEnabled','requirementSpecRequesters','linkedNativeEnabled','fastUsDelegation','independentUsDeliveryEnabled'].includes(key)))fail('UNKNOWN_WORKFLOW_POLICY_FIELD')
  if(config.linkedNativeEnabled!==undefined&&typeof config.linkedNativeEnabled!=='boolean')fail('INVALID_LINKED_NATIVE_POLICY')
  if(config.sddRequirementSpecEnabled!==undefined&&typeof config.sddRequirementSpecEnabled!=='boolean'||config.requirementSpecRequesters!==undefined&&(!Array.isArray(config.requirementSpecRequesters)||config.requirementSpecRequesters.some(s=>typeof s!=='string'||!s)))fail('INVALID_REQUIREMENT_SPEC_POLICY')
  for(const key of ['sddAutomaticRegistration','automaticReleaseRegistration','sddNativeLifecycle','independentUsDeliveryEnabled'])if(config[key]!==undefined&&typeof config[key]!=='boolean')fail('INVALID_AUTOMATION_POLICY')
  for(const key of ['sddDomainId','sddPlanningRepository','sddCategory'])if(config[key]!==undefined&&(typeof config[key]!=='string'||!config[key].trim()))fail('INVALID_SDD_ROUTING_POLICY')
  for(const server of [config.sddServerUrl,...config.allowedSddServers??[]].filter(Boolean)){
    const url=new URL(server)
    if(url.origin!==server||url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))fail('INVALID_SDD_SERVER')
  }
  if(config.repositoryUrl)parseRepository(config.repositoryUrl)
  if(config.allowedRepositories){if(!Array.isArray(config.allowedRepositories))fail('INVALID_ALLOWED_REPOSITORIES');config.allowedRepositories.forEach(parseRepository)}
  if(config.simpleBaselineFromSubmission!==undefined&&typeof config.simpleBaselineFromSubmission!=='boolean')fail('INVALID_SIMPLE_BASELINE_POLICY')
  if(config.requiredCiWorkflows&&(!Array.isArray(config.requiredCiWorkflows)||config.requiredCiWorkflows.some(x=>typeof x!=='string'||!x.trim())))fail('INVALID_REQUIRED_CI_WORKFLOWS')
  const rule=config.fastUsDelegation??config.simpleRatDelegation
  if(rule){
    if(typeof rule.enabled!=='boolean'||!Number.isFinite(rule.maxWorkload)||rule.maxWorkload<=0)fail('INVALID_RAT_DELEGATION')
    for(const key of ['requesters','sources','priorities'])if(!Array.isArray(rule[key])||!rule[key].length||rule[key].some(x=>typeof x!=='string'||!x.trim()))fail('INCOMPLETE_RAT_DELEGATION')
    if(rule.priorities.some(x=>!['P0','P1','P2','P3'].includes(x)))fail('INVALID_RAT_PRIORITIES')
  }
  if(config.reviewers)for(const [role,people] of Object.entries(config.reviewers))if(!['rat','tmg','ccb'].includes(role)||!Array.isArray(people)||people.some(x=>typeof x!=='string'||!x))fail('INVALID_WORKFLOW_REVIEWERS')
}

export async function runBusinessCommand(api,action,args,deps={}){
  const opts=options(args),teamId=teamNumber(opts.value('team-id')),apply=opts.flag('apply')
  const process=deps.process??advanceBusiness
  if(action==='monthly-plan'){
    if(apply)fail('READ_ONLY_ACTION_DOES_NOT_ACCEPT_APPLY')
    const month=opts.value('month',currentPlanningMonth());if(planningMonth(month)!==month)fail('INVALID_PLANNING_MONTH')
    return {ok:true,readOnly:true,teamId,...firstRow(await api('queries','workflow.monthlyPlan',{teamId,month}))}
  }
  if(action==='my-items'){
    if(apply)fail('READ_ONLY_ACTION_DOES_NOT_ACCEPT_APPLY')
    return personalItems(api,teamId,{scope:opts.value('scope','current'),loadTeam:deps.loadTeam??readTeamRow})
  }
  if(action==='advance')return process(api,teamId,{apply})
  if(action==='check-change')return {ok:true,...await checkExecution(api,teamId,opts.value('id'),{operation:opts.value('operation','prepare'),inputVersion:opts.value('input-version')})}
  if(action==='create-fast-us'){
    const row=await (deps.loadTeam??readTeamRow)(api,teamId),input=jsonFile(opts),requestId=opts.value('request-id')
    if(!/^[A-Za-z0-9._-]{1,100}$/.test(requestId??''))fail('EXPLICIT_REQUEST_ID_REQUIRED')
    const policy=firstRow(await api('queries','workflow.policy',{teamId})),config=policy?JSON.parse(policy.config):{}
    const actor=firstRow(await api('queries','workflow.identity',{}))?.account
    if(config.linkedNativeEnabled!==true)fail('LINKED_NATIVE_NOT_ENABLED')
    validateFastUs(input,config.fastUsDelegation??config.simpleRatDelegation,actor)
    if(!apply)return {ok:true,dryRun:true,input,actor,policyRevision:policy.revision}
    const result=await api('mutations','workflow.createFastUS',{teamId,input:JSON.stringify(input),requestId,expectedRevision:row.revision})
    if(result?.changes!==1&&!result.replayed)fail('FAST_US_CREATION_CONFLICT')
    return {ok:true,...result,advancement:await process(api,teamId)}
  }
  if(action==='notifications')return {ok:true,notices:(await api('queries','workflow.notices',{teamId,limit:200})).rows}
  if(action==='workflow-policy'){
    const config=jsonFile(opts);validatePolicy(config)
    const old=firstRow(await api('queries','workflow.policy',{teamId}))
    if(!apply)return {ok:true,dryRun:true,teamId,config,previousRevision:old?.revision??-1}
    mustChange(await api('mutations',old?'workflow.policyUpdate':'workflow.policySet',{teamId,config:JSON.stringify(config),expectedRevision:old?.revision??-1}),'WORKFLOW_POLICY_CONFLICT_OR_FORBIDDEN')
    return {ok:true,advancement:await process(api,teamId)}
  }
  if(action==='create-rr'){
    const row=await (deps.loadTeam??readTeamRow)(api,teamId),data=JSON.parse(row.data),input=jsonFile(opts),requestId=opts.value('request-id')
    if(!/^[A-Za-z0-9._-]{1,100}$/.test(requestId??''))fail('EXPLICIT_REQUEST_ID_REQUIRED')
    if(typeof input.title!=='string'||!input.title.trim()||typeof input.sourceChannel!=='string'||!input.sourceChannel.trim())fail('RR_TITLE_AND_SOURCE_REQUIRED')
    const id='workflow-rr:'+requestId,prior=data.tasks.find(t=>t.id===id)
    if(prior){
      const original=firstRow(await api('queries','workflow.receipt',{teamId,requestId}))
      if(!original||!equal(JSON.parse(original.payload).input,input))fail('BUSINESS_REQUEST_ID_CONFLICT')
      return {ok:true,replayed:true,itemId:id}
    }
    const actor=firstRow(await api('queries','workflow.identity',{}))?.account
    const selfMember=data.members?.find(m=>m.accountId===actor||m.name===actor)
    const recipient=Object.hasOwn(input,'recipientId')?input.recipientId:input.profile==='simple'&&input.sourceChannel==='自规划'?selfMember?.id??null:null
    const task={id,kind:'RR',requirementKey:nextRequirementKey(data.tasks,'RR',new Date(),data.businessKeyCounters),title:input.title,sourceChannel:input.sourceChannel,
      design:input.design??'',acceptanceCriteria:input.acceptanceCriteria??'',workload:input.workload??0,priority:input.priority??'P2',iteration:input.iteration??null,
      recipientId:recipient,stageId:data.stages.find(s=>s.isPool)?.id,assigneeId:null,tags:[],progress:0,note:input.note??'',createdAt:new Date().toISOString(),
      workflowProfile:input.profile==='simple'?'simple':'standard',workflowScope:input.simpleScope,...(typeof input.hasUI==='boolean'?{hasUI:input.hasUI}:{})}
    if(!apply)return {ok:true,dryRun:true,task}
    mustChange(await api('mutations','workflow.createRR',{teamId,task:JSON.stringify(task),input:JSON.stringify(input),requestId,confirmedScope:input.confirmScope===true?1:0,expectedRevision:row.revision}),'RR_CREATION_CONFLICT_OR_FORBIDDEN')
    return {ok:true,itemId:id,businessKey:task.requirementKey,advancement:await process(api,teamId)}
  }
  const row=await (deps.loadTeam??readTeamRow)(api,teamId),data=JSON.parse(row.data)
  let item
  try{item=businessItem(data,opts.value('id'))}catch(error){
    if(!['business-context','confirm'].includes(action))throw error
    const removed=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:opts.value('id')})))
    if(!removed?.state.removal)throw error
    item={...removed.state.currentMaterial,id:removed.item_id}
  }
  if(action==='enroll'){
    const profile=opts.value('profile','standard'),config=opts.value('file')?jsonFile(opts):{}
    if(!['standard','simple'].includes(profile))fail('INVALID_WORKFLOW_PROFILE')
    if(!apply)return {ok:true,dryRun:true,itemId:item.id,profile,options:config}
    mustChange(await api('mutations','workflow.enroll',{teamId,itemId:item.id,profile,options:JSON.stringify(config)}),'WORKFLOW_ENROLLMENT_FORBIDDEN')
    return {ok:true,advancement:await process(api,teamId)}
  }
  const flow=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:item.id})))
  if(action==='start-fix-cycle'){
    const reason=opts.value('reason'),requestId=opts.value('request-id')
    if(!reason?.trim()||!/^[A-Za-z0-9._-]{1,100}$/.test(requestId??''))fail('FIX_CYCLE_REASON_AND_REQUEST_ID_REQUIRED')
    if(!apply)return {ok:true,dryRun:true,itemId:item.id,reason,currentCycle:item.executionCycle??1}
    const result=await api('mutations','workflow.startCycle',{teamId,itemId:item.id,reason,requestId,expectedRevision:row.revision})
    if(result.changes!==1&&!result.replayed)fail('FIX_CYCLE_CONFLICT')
    return {ok:true,...result,advancement:await process(api,teamId)}
  }
  if(action==='release-gate')return {ok:true,teamId,itemId:item.id,...firstRow(await api('queries','workflow.releaseGate',{teamId,itemId:item.id}))}
  if(action==='business-context')return {ok:true,teamId,itemId:item.id,businessKey:item.requirementKey??item.bugKey,title:item.title,
    requirement:{design:item.design,acceptanceCriteria:item.acceptanceCriteria,workload:item.workload,priority:item.priority,source:item.sourceChannel},
    workflow:flow,sdd:item.sdd,actor:firstRow(await api('queries','workflow.identity',{}))?.account}
  const legacyEdit=action==='edit-requirement'&&data.tasks.some(t=>t.id===item.id)&&!item.workflowManaged&&item.linkageVersion!==LINKAGE_VERSION
  if(!flow?.enabled&&!legacyEdit)fail('WORKFLOW_NOT_ENROLLED')
  if(action==='propose-removal'){
    const input=jsonFile(opts)
    if(typeof input.reason!=='string'||!input.reason.trim())fail('REMOVAL_REASON_REQUIRED')
    if(!apply)return {ok:true,dryRun:true,itemId:item.id,reason:input.reason}
    mustChange(await api('mutations','workflow.requestRemoval',{teamId,itemId:item.id,reason:input.reason,expectedRevision:flow.revision}),'REMOVAL_REQUEST_CONFLICT_OR_FORBIDDEN')
    return {ok:true,advancement:await process(api,teamId)}
  }
  if(action==='edit-requirement'){
    const edits=jsonFile(opts),allowed=['title','design','acceptanceCriteria','workload','priority','iteration','storyRole','storyActivity','storyValue','note','hasUI','monthlyEstimates']
    if(Object.keys(edits).some(key=>!allowed.includes(key)))fail('UNSUPPORTED_REQUIREMENT_FIELD')
    if(edits.workload!==undefined&&(!Number.isFinite(edits.workload)||edits.workload<0))fail('INVALID_WORKLOAD')
    if(edits.priority!==undefined&&!['P0','P1','P2','P3'].includes(edits.priority))fail('INVALID_PRIORITY')
    if(edits.hasUI!==undefined&&typeof edits.hasUI!=='boolean')fail('INVALID_UI_SCOPE')
    if(!apply)return {ok:true,dryRun:true,itemId:item.id,edits}
    mustChange(await api('mutations','workflow.editRequirement',{teamId,itemId:item.id,edits:JSON.stringify(edits),expectedRevision:row.revision}),'REQUIREMENT_EDIT_CONFLICT_OR_FORBIDDEN')
    return {ok:true,advancement:await process(api,teamId)}
  }
  if(action==='add-us'){
    if(flow.state.phase!=='baselined'||item.kind!=='IR')fail('IR_BASELINE_REQUIRED')
    const input=jsonFile(opts),requestId=opts.value('request-id')
    if(!/^[A-Za-z0-9._-]{1,100}$/.test(requestId??''))fail('EXPLICIT_REQUEST_ID_REQUIRED')
    const id='workflow-us:'+requestId,existing=data.tasks.find(x=>x.id===id)
    if(existing){if(existing.parentId!==item.id||existing.title!==input.title)fail('BUSINESS_REQUEST_ID_CONFLICT');return {ok:true,replayed:true,itemId:id}}
    if(typeof input.title!=='string'||!input.title.trim()||typeof input.design!=='string'||!input.design.trim()||typeof input.acceptanceCriteria!=='string'||!input.acceptanceCriteria.trim()||!Number.isFinite(input.workload)||input.workload<=0)fail('INCOMPLETE_US')
    const task={id,kind:'US',parentId:item.id,requirementKey:nextRequirementKey(data.tasks,'US',new Date(),data.businessKeyCounters),title:input.title,design:input.design,acceptanceCriteria:input.acceptanceCriteria,workload:input.workload,
      priority:input.priority??item.priority??'P2',stageId:data.stages.find(s=>s.isPool)?.id,assigneeId:input.assigneeId??item.assigneeId,iteration:item.iteration,
      requesterId:item.requesterId,reviewStatus:'passed',progress:0,tags:[],note:input.note??'',createdAt:new Date().toISOString(),
      storyRole:input.storyRole,storyActivity:input.storyActivity,storyValue:input.storyValue,...(input.monthlyEstimates?{monthlyEstimates:input.monthlyEstimates}:{})}
    if(!apply)return {ok:true,dryRun:true,task}
    mustChange(await api('mutations','workflow.addUS',{teamId,parentId:item.id,task:JSON.stringify(task),expectedRevision:row.revision}),'US_CREATION_CONFLICT_OR_FORBIDDEN')
    return {ok:true,itemId:id,businessKey:task.requirementKey,advancement:await process(api,teamId)}
  }
  const kind=action==='assess'?'assessment':action==='record-verification'?'verification':opts.value('kind')
  if(action==='confirm'&&!HUMAN_DECISIONS.includes(kind)||action!=='confirm'&&!TECHNICAL_RECORDS.includes(kind))fail('INVALID_BUSINESS_ACTION')
  const payload=jsonFile(opts),subjectVersion=opts.value('subject-version'),requestId=opts.value('request-id',!apply?randomUUID():undefined)
  return recordDecision(api,{teamId,itemId:item.id,kind,payload,subjectVersion,requestId,apply},{process})
}
