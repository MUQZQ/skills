import {readTeamRow} from '../team-reader.mjs'
// This projection is also used by the browser's native LocalApp tools. Keep
// its dependency graph read-only and browser-compatible (no Node crypto/fs).
const fail=code=>{throw Object.assign(new Error(code),{name:'SyncError',code})}

const first=result=>result?.row??result?.rows?.[0]
const decisions=new Set(['rat','walkthrough','reverse','tmg','ccb','acceptance'])
async function pages(api,name,teamId,key){
 const rows=[];let after=key==='id'?0:''
 for(let n=0;n<100;n++){
  const result=await api('queries',name,{teamId,after,limit:100}),batch=result.rows
  if(!Array.isArray(batch))fail('PERSONAL_QUERY_INCOMPLETE_PAGE')
  rows.push(...batch);if(batch.length<100)return rows
  const next=batch.at(-1)[key];if(next===after)fail('PERSONAL_QUERY_REPEATED_PAGE');after=next
 }
 fail('PERSONAL_QUERY_PAGE_LIMIT')
}
/** This entry never advances events, refreshes sources or records decisions. */
export async function personalItems(api,teamId,{scope='current',loadTeam=readTeamRow}={}){
 if(!['current','all'].includes(scope))fail('INVALID_PERSONAL_QUERY_SCOPE')
 const read=async(kind,name,params)=>{if(kind!=='queries')fail('PERSONAL_QUERY_WRITE_FORBIDDEN');return api(kind,name,params)}
 const account=first(await read('queries','workflow.identity',{}))?.account
 if(!account)fail('PERSONAL_QUERY_IDENTITY_REQUIRED')
 const row=await loadTeam(read,teamId),data=JSON.parse(row.data),iteration=data.iteration?.name??null
 const [flows,ci,policyResult,clockResult]=await Promise.all([
  pages(read,'workflow.list',teamId,'item_id'),pages(read,'workflow.ci',teamId,'id'),
  read('queries','workflow.policy',{teamId}),read('queries','workflow.clock',{teamId}),
 ])
 const policy=JSON.parse(first(policyResult)?.config??'{}'),clock=first(clockResult)?.revision
 const manager=row.owner===account||(typeof row.editors==='string'?JSON.parse(row.editors):row.editors??[]).includes(account)
 const members=data.members??[],byId=new Map((data.tasks??[]).map(t=>[t.id,t]))
 const bugIds=new Set((data.bugs??[]).map(b=>b.id))
 const who=id=>typeof id!=='string'?null:id===account?account:members.find(m=>m.id===id||m.accountId===id)?.accountId??null
 const states=new Map(flows.map(f=>[f.item_id,{...f,state:typeof f.state==='string'?JSON.parse(f.state):f.state}]))
 const sections={responsible:[],proposed:[],decisions:[]},otherIterations={responsible:0,proposed:0,decisions:0}
 const ancestry=item=>{let p=item;const seen=new Set();for(let n=0;n<8&&p;n++){if(seen.has(p.id))return null;seen.add(p.id);if(who(p.requesterId))return who(p.requesterId);p=byId.get(p.parentId)}return null}
 for(const item of [...data.tasks??[],...data.bugs??[]]){
  const flow=states.get(item.id),state=flow?.state??{},fresh=flow?.enabled===1&&flow.source_revision===row.revision&&flow.source_clock===clock
  const requested=state.nextAction?.action,reviewers=policy.reviewers?.[requested]
  const permitted=Array.isArray(reviewers)?reviewers.includes(account):manager
  const needsDecision=fresh&&state.nextAction?.actor==='human'&&decisions.has(requested)
    &&(['walkthrough','reverse','acceptance'].includes(requested)?state.requesterAccount===account:permitted)
  const assigned=Array.isArray(item.assigneeId)?item.assigneeId:[item.assigneeId]
  const responsible=assigned.some(id=>who(id)===account)||item.kind==='RR'&&who(item.recipientId)===account
  const proposed=ancestry(item)===account||item.reporterLogin===account
  const belongs={responsible,proposed,decisions:Boolean(needsDecision)}
  if(!Object.values(belongs).some(Boolean))continue
  if(scope==='current'&&item.iteration&&item.iteration!==iteration){for(const key of Object.keys(sections))if(belongs[key])otherIterations[key]++;continue}
  const ref=item.externalIssue??item.gitea??item,heads=new Set((item.pullRequests??[]).map(p=>p.headSha).filter(Boolean))
  const latest=ci.filter(c=>c.repo?.toLowerCase()===ref.repository?.toLowerCase()&&heads.has(c.commit_sha)&&(()=>{
    if(c.instance_url&&c.instance_url!==ref.instanceUrl)return false
    if(c.html_url){try{const url=new URL(c.html_url);return url.origin===ref.instanceUrl&&url.pathname.toLowerCase().startsWith('/'+ref.repository.toLowerCase()+'/actions/')}catch{return false}}
    return c.instance_url===ref.instanceUrl
  })())
    .sort((a,b)=>String(b.started_at??b.finished_at??'').localeCompare(String(a.started_at??a.finished_at??'')))[0]
  const projection={id:item.id,key:item.requirementKey??item.bugKey??item.url,title:item.title,kind:state.kind??item.kind??(bugIds.has(item.id)?'BUG':'US'),iteration:item.iteration??null,...(bugIds.has(item.id)?{foundInVersion:item.foundInVersion??null,fixedInVersion:item.fixedInVersion??null}:{}),unscheduled:!item.iteration,progress:item.progress??null,
   phase:state.phase??item.requirementStatus??item.status??item.stageId,workflowFresh:fresh,nextAction:state.nextAction??null,attention:state.attention??null,
   issue:ref.url??null,pullRequests:(item.pullRequests??[]).map(p=>({url:p.url,number:p.number,head:p.headSha})),
   latestCi:latest?{workflow:latest.workflow,status:latest.conclusion??latest.status,commit:latest.commit_sha,url:latest.html_url,at:latest.finished_at??latest.started_at}:null,
   observedAt:item.sdd?.observedAt??item.gitea?.syncedAt??item.syncedAt??null}
  for(const key of Object.keys(sections))if(belongs[key])sections[key].push(projection)
 }
 const last=first(await read('queries','teams.getRevision',{id:teamId}))?.revision
 if(last!==row.revision)fail('PERSONAL_QUERY_CHANGED_RETRY')
 const mappedMemberIds=members.filter(m=>m.accountId===account).map(m=>m.id)
 return {ok:true,readOnly:true,account,teamId,sourceRevision:row.revision,scope,iteration,includesUnscheduled:scope==='current',mappedMemberIds,
  warnings:mappedMemberIds.length?[]:['本人成员映射未配置，归属列表可能不完整；请管理员绑定账号，不按姓名或拼音猜测。'],
  counts:Object.fromEntries(Object.entries(sections).map(([key,items])=>[key,items.length])),otherIterations,sections}
}
