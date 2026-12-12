import {readTeamRow} from '../team-reader.mjs'
import {persistTeamData} from '../team-writer.mjs'
import {equal,fail} from './gitea-sync-common.mjs'
import {evaluateItem,projectAutomaticData,versionOf,isBug} from './business-workflow.mjs'

export const firstRow=value=>value?.row??value?.rows?.[0]??(value&&typeof value==='object'&&!('row'in value)&&!('rows'in value)?value:null)
export function decodeFlow(row){return row?{...row,options:typeof row.options==='string'?JSON.parse(row.options):row.options??{},state:typeof row.state==='string'?JSON.parse(row.state):row.state??{}}:null}
async function collect(api,name,teamId,key,numeric=false){
  const out=[];let after=numeric?0:''
  for(let page=0;page<100;page++){
    let limit=100,result
    for(;;){
      try{result=await api('queries',name,{teamId,after,limit});break}
      catch(error){if(error.code==='PLATFORM_HTTP_413'&&limit>1){limit=Math.ceil(limit/2);continue}throw error}
    }
    const rows=result?.rows
    if(!Array.isArray(rows))fail('WORKFLOW_INCOMPLETE_PAGE')
    out.push(...rows)
    if(rows.length<limit)return out
    const next=rows.at(-1)[key]
    if(next===after)fail('WORKFLOW_REPEATED_PAGE')
    after=next
  }
  fail('WORKFLOW_PAGE_LIMIT')
}
const manager=(row,user)=>row.owner===user||(typeof row.editors==='string'?JSON.parse(row.editors):row.editors??[]).includes(user)

/** Recompute on CAS conflicts; never replay a stale plan or change a receipt's subject version. */
export async function processTeamEvents(api,teamId,{apply=true,now=()=>new Date().toISOString(),loadTeam=readTeamRow,persist=persistTeamData,maxPasses=12}={}){
  const notices=[]
  for(let pass=0;pass<maxPasses;pass++){
    if(apply&&pass===0&&!firstRow(await api('queries','workflow.workerAccess',{teamId})))return {ok:true,enqueued:true,workerRequired:true,notifications:[],reason:'TEAM_WORKER_REQUIRED'}
    if(apply&&pass===0){
      const pending=await api('queries','workflow.pending',{teamId,limit:1})
      if(pending.rows?.length===0){
        const work=await api('queries','workflow.automaticActions',{teamId})
        return {ok:true,idle:true,processed:0,notifications:[],actions:(work.rows??[]).map(f=>({itemId:f.item_id,...JSON.parse(f.state).nextAction}))}
      }
    }
    let row
    try{row=await loadTeam(api,teamId)}catch(error){if(error.message==='Team changed during read; read again explicitly')continue;throw error}
    const data=JSON.parse(row.data)
    const identity=firstRow(await api('queries','workflow.identity',{}))
    if(apply&&!manager(row,identity?.account))return {ok:true,enqueued:true,workerRequired:true,notifications:[],reason:'TEAM_WORKER_REQUIRED'}
    const clock=firstRow(await api('queries','workflow.clock',{teamId}))?.revision
    if(!Number.isSafeInteger(clock))fail('WORKFLOW_CLOCK_MISSING')
    const [rawFlows,receipts,ci,deployments,policyRow,pending]=await Promise.all([
      collect(api,'workflow.list',teamId,'item_id'),collect(api,'workflow.receipts',teamId,'id',true),collect(api,'workflow.ci',teamId,'id',true),collect(api,'workflow.deployments',teamId,'id',true),
      api('queries','workflow.policy',{teamId}),api('queries','workflow.pending',{teamId,limit:200}),
    ])
    const policyData=firstRow(policyRow),policy=policyData?{...policyData,config:JSON.parse(policyData.config)}:{revision:0,config:{}}
    const flows=new Map(rawFlows.map(row=>[row.item_id,decodeFlow(row)]))
    const items=[...data.tasks,...(data.bugs??[])]
    // New RR/BUG start automatically; migration 011 marks existing work disabled.
    for(const item of items){
      if(!flows.has(item.id))flows.set(item.id,{team_id:teamId,item_id:item.id,enabled:item.kind==='RR'||isBug(item)||item.linkageVersion==='linked-native-v1'?1:0,profile:item.workflowProfile==='simple'?'simple':'standard',options:{simpleScope:item.workflowScope},state:{},revision:-1})
    }
    const ordered=[...items.filter(x=>x.kind==='RR'),...items.filter(x=>x.kind==='IR'),...items.filter(x=>x.kind!=='RR'&&x.kind!=='IR')]
    for(const item of ordered){
      const flow=flows.get(item.id),parent=flows.get(item.parentId)
      if(parent?.enabled){
        if(!flow.enabled){flow.enabled=1;flow.profile=parent.profile}
        flow.options={...parent.options,...flow.options}
      }
      if(!flow.enabled)continue
      flow.state=evaluateItem({data,item,flow,flows,receipts,policy,ci,deployments,now:now()})
      const source=item.externalIssue??item.gitea??(isBug(item)?item:null)
      if((flow.state.kind==='US'||isBug(item))&&source?.issueId&&source.instanceUrl&&source.repository&&flow.state.phase!=='completed'){
        const owners=await api('queries','workflow.issueOwners',{instanceUrl:source.instanceUrl,repository:source.repository,issueId:source.issueId})
        if((owners.rows??[]).some(owner=>owner.team_id!==teamId||owner.item_id!==item.id))flow.state={...flow.state,phase:'sync-conflict',decisionScopes:{},nextAction:{action:'resolve-issue-ownership',actor:'human',requiresHuman:true},attention:{category:'exception',reason:'ISSUE_ALREADY_BOUND_ELSEWHERE',subjectVersion:versionOf({source,owners:owners.rows})}}
      }
    }
    for(const flow of flows.values()){
      if(!flow.enabled||items.some(item=>item.id===flow.item_id))continue
      const before=flow.state.appliedScope??flow.state.baselineVersion
      if(!before){flow.state={...flow.state,phase:'cancelled',decisionScopes:{},nextAction:{action:'done',actor:'wait',requiresHuman:false}};continue}
      const scope=versionOf({kind:'ccb',before,removed:true})
      const decision=receipts.filter(r=>r.item_id===flow.item_id&&r.kind==='ccb'&&r.subject_version===scope).at(-1)
      const approved=decision&&JSON.parse(decision.payload).decision==='approve'
      flow.state={...flow.state,phase:approved?'cancelled':'ccb',decisionScopes:approved?{}:{ccb:scope},
        nextAction:{action:approved?'done':'ccb',actor:approved?'wait':'human',requiresHuman:!approved},
        removal:true,attention:approved?undefined:{category:'decision',reason:'CCB_REQUIRED_FOR_REMOVAL',subjectVersion:scope}}
    }
    for(const item of [...ordered.filter(t=>t.kind==='IR'),...ordered.filter(t=>t.kind==='RR')]){
      const flow=flows.get(item.id)
      if(flow?.enabled)flow.state=evaluateItem({data,item,flow,flows,receipts,policy,ci,deployments,now:now()})
    }
    const projection=projectAutomaticData(data,flows,now())
    const active=[...flows.values()].filter(flow=>flow.enabled)
    if(!apply)return {ok:true,dryRun:true,sourceRevision:row.revision,flows:active,automaticChanges:projection.changed,notifications:active.filter(f=>f.state.attention).map(f=>({itemId:f.item_id,...f.state.attention}))}
    if(projection.changed){
      try{await persist(api,row,projection.data)}catch(error){if(error.code==='TEAM_CONFLICT'||error.status===409)continue;throw error}
      continue
    }
    let conflict=false
    for(const flow of active){
      const old=rawFlows.find(f=>f.item_id===flow.item_id)
      if(old&&old.source_revision===row.revision&&old.source_clock===clock&&equal(JSON.parse(old.state),flow.state)&&old.enabled===flow.enabled)continue
      const updated=await api('mutations','workflow.cache',{teamId,itemId:flow.item_id,enabled:1,profile:flow.profile,state:JSON.stringify(flow.state),sourceRevision:row.revision,sourceClock:clock,expectedRevision:flow.revision})
      if(updated?.changes!==1){conflict=true;break}
    }
    if(conflict)continue
    for(const flow of active){
      const a=flow.state.attention,noticeId=a?versionOf({teamId,itemId:flow.item_id,...a}):''
      await api('mutations','workflow.resolveNotices',{teamId,itemId:flow.item_id,keepId:noticeId,sourceClock:clock,clearExceptions:['sync-issue','bind-existing-issue'].includes(flow.state.nextAction?.action)?0:1})
      if(a){
        const created=await api('mutations','workflow.notice',{teamId,itemId:flow.item_id,noticeId,...a,sourceRevision:row.revision,sourceClock:clock})
        if(created?.changes===1)notices.push({id:noticeId,itemId:flow.item_id,...a})
      }
    }
    const endClock=firstRow(await api('queries','workflow.clock',{teamId}))?.revision
    if(endClock!==clock)continue
    const ids=(pending.rows??[]).map(e=>e.id)
    if(ids.length){
      const ack=await api('mutations','workflow.ack',{teamId,eventIds:JSON.stringify(ids),sourceRevision:row.revision,sourceClock:clock})
      if(ack?.changes!==ids.length)continue
    }
    if(ids.length===200)continue
    return {ok:true,sourceRevision:row.revision,sourceClock:clock,processed:ids.length,notifications:notices,
      actions:active.map(f=>({itemId:f.item_id,profile:f.state.profile,...f.state.nextAction})),
      flows:active.map(f=>({itemId:f.item_id,phase:f.state.phase}))}
  }
  return {ok:true,pending:true,reason:'WORKFLOW_RETRY_PENDING',notifications:notices}
}
