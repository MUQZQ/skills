import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {readTeamRow} from '../team-reader.mjs'
import {options,teamNumber,fail,equal,sanitizedError} from './gitea-sync-common.mjs'
import {firstRow,decodeFlow} from './business-events.mjs'
import {versionOf} from './business-workflow.mjs'
import {teamPermissions} from '../../app/src/lib/teamPermissions.ts'
import {canDeleteLocalBug} from '../../app/src/lib/bugEditing.ts'
import {bugVersion,bugVersionInput} from '../../integrations/bug-versions.mjs'
import {validateBugVersionSelection} from '../../integrations/platform-bug-versions.mjs'

export const bugActions=['bug-context','bug-versions','create-bug','edit-bug','set-bug-status','reassign-bug','delete-bug']
const statuses=['analysis','fixing','testing','acceptance','closed']
const editFields=['title','note','severity','iteration','status','foundInVersion','fixedInVersion','workload','monthlyEstimates']
const jsonFile=opts=>{
  if(!opts.value('file'))fail('BUG_JSON_FILE_REQUIRED')
  const value=JSON.parse(readFileSync(opts.value('file'),'utf8'))
  if(!value||typeof value!=='object'||Array.isArray(value))fail('INVALID_BUG_INPUT')
  return value
}
const valueOf=(bug,key)=>bug[key]??(key==='note'?'':null)
const isPlatform=bug=>bug.origin==='platform'||Boolean(bug.bugKey&&bug.sourceKey==='platform:'+bug.bugKey)
function inputFields(value,allowed){
  if(Object.keys(value).some(key=>!allowed.includes(key)))fail('UNSUPPORTED_BUG_FIELD')
  const result={...value}
  for(const [key,item]of Object.entries(result)){
    if(['foundInVersion','fixedInVersion'].includes(key)){result[key]=bugVersion(item,{strict:true});continue}
    if(['iteration','assigneeId'].includes(key)&&item===null)continue
    if(key==='workload'){if(!Number.isFinite(item)||item<0)fail('INVALID_WORKLOAD');continue}
    if(key==='monthlyEstimates'){if(!item||typeof item!=='object'||Array.isArray(item))fail('INVALID_MONTHLY_ESTIMATE');continue}
    if(typeof item!=='string')fail('INVALID_BUG_FIELD_TYPE')
    result[key]=item.trim()
    if(key==='title'&&!result[key])fail('BUG_TITLE_REQUIRED')
    if(key==='severity'&&!['P0','P1','P2','P3'].includes(result[key]))fail('INVALID_BUG_SEVERITY')
    if(key==='status'&&!statuses.includes(result[key]))fail('INVALID_BUG_STATUS')
  }
  if('iteration'in result)result.iteration=result.iteration||null
  return result
}
function findBug(data,key){
  if(!key)fail('BUG_ID_REQUIRED')
  const found=(data.bugs??[]).filter(b=>b.id===key||b.bugKey===key||b.url&&b.url===key)
  if(found.length!==1)fail(found.length?'AMBIGUOUS_BUG_ID':'BUG_NOT_FOUND')
  return found[0]
}
function scope(row,actor){
  const data=JSON.parse(row.data),editors=typeof row.editors==='string'?JSON.parse(row.editors):row.editors??[]
  const identity=teamPermissions(actor,row.owner,editors,data.members??[])
  return {row,data,...identity,actor}
}
const canEdit=(ctx,bug)=>ctx.manager||Boolean(bug.assigneeId&&ctx.memberIds.includes(bug.assigneeId))
const itemVersion=bug=>versionOf(bug)
function view(ctx,bug,flow){
  const managed=bug.workflowManaged===true||flow?.enabled===1
  const deleteMode=managed?(flow?.enabled===1?'request-cancellation':'wait-workflow'):(canDeleteLocalBug(bug,false)?'physical':'retain-source')
  return {teamId:ctx.row.id,revision:ctx.row.revision,actor:ctx.actor,role:ctx.manager?'manager':ctx.memberIds.length?'member':'viewer',
    itemId:bug.id,businessKey:bug.bugKey,title:bug.title,note:bug.note??'',status:bug.status,severity:bug.severity,
    foundInVersion:bug.foundInVersion??null,fixedInVersion:bug.fixedInVersion??null,
    workload:bug.workload??null,monthlyEstimates:bug.monthlyEstimates??null,assigneeId:bug.assigneeId??null,iteration:bug.iteration??null,url:bug.url??null,sourceState:bug.sourceState,
    itemVersion:itemVersion(bug),sourceFactsReadOnly:true,
    permissions:{create:ctx.manager||ctx.memberIds.length>0,edit:canEdit(ctx,bug),reassign:ctx.manager,delete:ctx.manager&&['physical','request-cancellation'].includes(deleteMode)},deleteMode,
    ...(ctx.manager?{assignees:ctx.data.members.map(m=>({id:m.id,name:m.name,accountId:m.accountId}))}:{})}
}
async function audit(api,ctx,bug,action,requestId,summary){
  try{
    await api('mutations','audit.append',{teamId:ctx.row.id,entries:JSON.stringify([{id:`bug-skill:${ctx.row.id}:${requestId}`,action,targetType:'bug',targetId:bug.id,targetName:bug.title,summary}])})
    return {recorded:true}
  }catch(error){return {pending:true,error:sanitizedError(error)}}
}
function checkVersion(opts,bug){
  const expected=opts.value('item-version',undefined)
  if(expected!==undefined&&(!/^[a-f0-9]{64}$/.test(expected)||expected!==itemVersion(bug)))fail('BUG_VERSION_CHANGED')
}
async function receipt(api,teamId,requestId){return firstRow(await api('queries','workflow.receipt',{teamId,requestId}))}
async function memberAck(api,ctx,name,params,input){
  const result=await api('mutations',name,{id:ctx.row.id,expectedRevision:ctx.row.revision,...params})
  if(result?.changes===1)return {itemId:result.bugId??params.bugId??'member-bug:'+params.requestId,replayed:false}
  const prior=await receipt(api,ctx.row.id,params.requestId),kind=name==='teams.addMyBugCAS'?'bug-registration':'bug-edit'
  if(!prior||prior.actor!==ctx.actor||prior.kind!==kind||params.bugId&&prior.item_id!==params.bugId||!equal(JSON.parse(prior.payload).input,input))fail('BUG_WRITE_REJECTED_OR_REQUEST_CONFLICT')
  return {itemId:prior.item_id,replayed:true}
}

/** Tracking commands never enroll work, sync external systems, or record human decisions. */
export async function runBugCommand(api,action,args,deps={}){
  const opts=options(args),teamId=teamNumber(opts.value('team-id')),apply=opts.flag('apply'),load=deps.loadTeam??readTeamRow
  if(['bug-context','bug-versions'].includes(action)&&apply)fail('READ_ONLY_ACTION_DOES_NOT_ACCEPT_APPLY')
  const actor=firstRow(await api('queries','workflow.identity',{}))?.account
  if(!actor)fail('BUG_IDENTITY_REQUIRED')
  let ctx=scope(await load(api,teamId),actor)
  if(action==='bug-versions')return {ok:true,readOnly:true,teamId,versions:(await api('queries','workflow.bugVersions',{teamId})).rows??[]}
  const currentView=async(context,bug)=>view(context,bug,decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:bug.id}))))
  const requestId=opts.value('request-id',action==='create-bug'?undefined:randomUUID())
  if(action!=='bug-context'&&!/^[A-Za-z0-9._-]{1,100}$/.test(requestId??''))fail('EXPLICIT_BUG_REQUEST_ID_REQUIRED')
  if(action==='bug-context'){
    if(apply)fail('READ_ONLY_ACTION_DOES_NOT_ACCEPT_APPLY')
    const bug=findBug(ctx.data,opts.value('id')),flow=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:bug.id})))
    return {ok:true,...view(ctx,bug,flow),availableVersions:(await api('queries','workflow.bugVersions',{teamId})).rows??[]}
  }
  let input,original,originalId
  if(action==='create-bug'){
    const raw=jsonFile(opts)
    input=inputFields(raw,['title','note','severity','iteration','assigneeId','foundInVersion','fixedInVersion','workload','monthlyEstimates'])
    if(!input.title)fail('BUG_TITLE_REQUIRED')
    input={title:input.title,note:input.note??'',severity:input.severity??'P2',iteration:input.iteration??null,...bugVersionInput(input,{create:true}),...Object.fromEntries(['workload','monthlyEstimates'].filter(k=>k in input).map(k=>[k,input[k]])),...('assigneeId'in raw?{assigneeId:input.assigneeId}: {})}
    if(!ctx.manager&&'assigneeId'in raw)fail('BUG_REASSIGN_MANAGER_ONLY')
    if(!ctx.manager&&!ctx.memberIds.length)fail('BUG_MEMBER_MAPPING_REQUIRED')
  }else{
    original=findBug(ctx.data,opts.value('id'));originalId=original.id;checkVersion(opts,original)
    if(action==='edit-bug')input=inputFields(jsonFile(opts),editFields)
    else if(action==='set-bug-status')input=inputFields({status:opts.value('status')},['status'])
    else if(action==='reassign-bug'){
      if(!ctx.manager)fail('BUG_REASSIGN_MANAGER_ONLY')
      const id=opts.value('assignee-id'),account=opts.value('assignee-account')
      if((id===undefined)===(account===undefined))fail('ONE_BUG_ASSIGNEE_REQUIRED')
      if(account!==undefined){
        const matches=ctx.data.members.filter(m=>(m.accountId?.trim()||m.name)===account)
        if(matches.length!==1)fail('BUG_ASSIGNEE_ACCOUNT_NOT_UNIQUE')
        input={assigneeId:matches[0].id}
      }else input={assigneeId:id==='none'?null:id}
    }else if(action==='delete-bug'){
      if(!ctx.manager)fail('BUG_DELETE_MANAGER_ONLY')
      if(!opts.value('reason')?.trim())fail('BUG_REMOVAL_REASON_REQUIRED')
      input={}
    }else fail('UNKNOWN_BUG_ACTION')
    if(!ctx.manager&&!canEdit(ctx,original))fail('BUG_NOT_ASSIGNED_TO_ACCOUNT')
    if('title'in input&&!isPlatform(original))fail('BUG_SOURCE_TITLE_READ_ONLY')
  }
  const managerAtStart=ctx.manager
  if(action==='set-bug-status'&&original?.linkageVersion==='linked-native-v1'&&original.sdd?.completed===true&&original.status==='closed'&&input.status!=='closed'){
    if(!apply)return {ok:true,dryRun:true,operation:action,...await currentView(ctx,original),startsFixCycle:true,targetStatus:input.status}
    const result=await api('mutations','workflow.startCycle',{teamId,itemId:original.id,requestId,expectedRevision:ctx.row.revision,reason:opts.value('reason','重新流转已关闭 BUG'),targetStatus:input.status})
    if(result?.changes!==1&&!result.replayed)fail('FIX_CYCLE_CONFLICT')
    const fresh=scope(await load(api,teamId),actor)
    return {ok:true,applied:true,operation:action,...result,...await currentView(fresh,findBug(fresh.data,original.id))}
  }
  const versionBefore=original??(action==='create-bug'?ctx.data.bugs?.find(b=>['member-bug:'+requestId,'skill-bug:'+requestId].includes(b.id)):undefined)
  if(['create-bug','edit-bug'].includes(action)&&['foundInVersion','fixedInVersion'].some(k=>input[k]&&(versionBefore?.[k]??null)!==input[k]))validateBugVersionSelection(input,versionBefore,(await api('queries','workflow.bugVersions',{teamId})).rows??[])
  for(let attempt=0;attempt<3;attempt++){
    if(ctx.manager!==managerAtStart)fail('BUG_PERMISSION_CHANGED')
    const bug=originalId?findBug(ctx.data,originalId):null
    if(bug)checkVersion(opts,bug)
    if(bug&&!ctx.manager&&!canEdit(ctx,bug))fail('BUG_NOT_ASSIGNED_TO_ACCOUNT')
    if(action==='delete-bug'){
      if(!equal(bug,original))fail('BUG_CONCURRENT_DELETE_CONFLICT')
      const flow=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:bug.id}))),details=view(ctx,bug,flow)
      if(!apply)return {ok:true,dryRun:true,operation:action,...details,reason:opts.value('reason')}
      if(details.deleteMode==='wait-workflow')fail('BUG_CANCELLATION_NOT_READY')
      if(details.deleteMode==='retain-source')fail('BUG_LINKED_RECORD_MUST_BE_RETAINED')
      try{
        if(details.deleteMode==='request-cancellation'){
          const result=await api('mutations','workflow.requestRemoval',{teamId,itemId:bug.id,reason:opts.value('reason'),expectedRevision:flow.revision})
          if(result.changes!==1)fail('BUG_CANCELLATION_REJECTED')
          return {ok:true,applied:true,enqueued:true,deleted:false,recordRetained:true,teamId,itemId:bug.id,businessKey:bug.bugKey}
        }
        const remaining=ctx.data.bugs.filter(b=>b.id!==bug.id)
        const result=await api('mutations','teams.patchFieldCAS',{id:teamId,expectedRevision:ctx.row.revision,field:'bugs',value:JSON.stringify(remaining)})
        if(result.changes!==1)fail('BUG_DELETE_REJECTED')
        const log=await audit(api,ctx,bug,'bug.delete',requestId,'删除未关联来源的本地 BUG「'+bug.title+'」：'+opts.value('reason'))
        return {ok:true,applied:true,deleted:true,teamId,itemId:bug.id,businessKey:bug.bugKey,audit:log}
      }catch(error){
        if(!(error.status===409||error.code==='TEAM_CONFLICT')||attempt===2)throw error
        const fresh=scope(await load(api,teamId),actor);if(fresh.row.revision===ctx.row.revision)throw error
        ctx=fresh;continue
      }
    }
    const fields=Object.keys(input)
    if(bug)for(const key of fields){if(!equal(valueOf(bug,key),valueOf(original,key))&&!equal(valueOf(bug,key),input[key]))fail('BUG_CONCURRENT_FIELD_CONFLICT')}
    if('assigneeId'in input&&input.assigneeId!==null&&!ctx.data.members.some(m=>m.id===input.assigneeId))fail('BUG_ASSIGNEE_NOT_IN_TEAM')
    const changes=bug?Object.fromEntries(fields.filter(k=>!equal(valueOf(bug,k),input[k])).map(k=>[k,input[k]])):input
    if(bug&&!Object.keys(changes).length)return {ok:true,noop:true,operation:action,...await currentView(ctx,bug)}
    if(!apply)return {ok:true,dryRun:true,operation:action,teamId,actor,requestId,...(bug?{...await currentView(ctx,bug),changes}:{input,assigneeId:ctx.manager?('assigneeId'in input?input.assigneeId:ctx.memberIds[0]??null):ctx.memberIds[0],...(ctx.manager?{assignees:ctx.data.members.map(m=>({id:m.id,name:m.name,accountId:m.accountId}))}:{})})}
    try{
      let ack,changed
      if(action==='create-bug'){
        const prior=await receipt(api,teamId,requestId)
        if(prior){
          if(prior.actor!==actor||prior.kind!=='bug-registration'||!equal(JSON.parse(prior.payload).input,input))fail('BUG_REQUEST_ID_CONFLICT')
          const saved=(ctx.data.bugs??[]).find(b=>b.id===prior.item_id)
          if(!saved)fail('BUG_REGISTRATION_REMOVED')
          return {ok:true,replayed:true,operation:action,...await currentView(ctx,saved)}
        }
        const existing=(ctx.data.bugs??[]).filter(b=>['skill-bug:'+requestId,'member-bug:'+requestId].includes(b.id))
        if(existing.length>1)fail('BUG_REQUEST_ID_CONFLICT')
        if(existing.length){
          const saved=existing[0],prior=await receipt(api,teamId,requestId)
          const standard={...Object.fromEntries(['title','note','severity','iteration'].map(k=>[k,input[k]])),...bugVersionInput(input,{create:true})}
          const valid=prior?prior.actor===actor&&prior.kind==='bug-registration'&&prior.item_id===saved.id&&equal(JSON.parse(prior.payload).input,standard)&&!('assigneeId'in input)
            :saved.id==='skill-bug:'+requestId&&saved.requesterId===actor&&equal(Object.fromEntries(Object.keys(standard).map(k=>[k,valueOf(saved,k)])),standard)&&saved.assigneeId===('assigneeId'in input?input.assigneeId:ctx.memberIds[0]??null)
          if(!valid)fail('BUG_REQUEST_ID_CONFLICT')
          return {ok:true,replayed:true,operation:action,...await currentView(ctx,saved)}
        }
      }
      if(action==='create-bug'||!ctx.manager){
        const {assigneeId,...registrationInput}=input
        ack=action==='create-bug'?await memberAck(api,ctx,'teams.addMyBugCAS',{requestId,...registrationInput,...('assigneeId'in input?{assignment:JSON.stringify({assigneeId})}:{})},input)
          :await memberAck(api,ctx,'teams.updateMyBugCAS',{requestId,bugId:bug.id,edits:JSON.stringify(changes)},changes)
      }else{
        let list=[...(ctx.data.bugs??[])]
        changed={...bug,...changes,updatedAt:new Date().toISOString()};list=list.map(b=>b.id===bug.id?changed:b)
        const result=await api('mutations','teams.patchFieldCAS',{id:teamId,expectedRevision:ctx.row.revision,field:'bugs',value:JSON.stringify(list)})
        if(result.changes!==1)fail('BUG_WRITE_REJECTED')
        ack={itemId:changed.id,replayed:false}
        ack.audit=await audit(api,ctx,changed,action==='create-bug'?'bug.add':'bug.update',requestId,(action==='create-bug'?'登记 BUG「':'更新 BUG「')+changed.title+'」'+(action==='create-bug'?'':'：'+Object.keys(changes).join('、')))
      }
      const fresh=scope(await load(api,teamId),actor),saved=findBug(fresh.data,ack.itemId)
      return {ok:true,applied:true,operation:action,requestId,replayed:ack.replayed,...await currentView(fresh,saved),...(ack.audit?{audit:ack.audit}:{})}
    }catch(error){
      if(!(error.status===409||error.code==='TEAM_CONFLICT')||attempt===2)throw error
      const fresh=scope(await load(api,teamId),actor);if(fresh.row.revision===ctx.row.revision)throw error
      ctx=fresh
    }
  }
  fail('BUG_WRITE_RETRY_PENDING')
}
