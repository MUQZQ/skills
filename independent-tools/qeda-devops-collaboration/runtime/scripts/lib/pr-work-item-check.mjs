import {createHash} from 'node:crypto'
import {readTeamRow} from '../team-reader.mjs'
import {firstRow} from './business-events.mjs'
import {fail} from './gitea-sync-common.mjs'
import {evaluatePrWorkItems,pullInputVersion,PR_WORK_ITEM_CONTEXT,withPrWorkItemReferences,prBranchMatches} from './pr-work-item-gate.mjs'

async function flows(api,teamId){const rows=[];let after='';for(let page=0;page<100;page++){const r=await api('queries','workflow.list',{teamId,after,limit:200});if(!Array.isArray(r.rows))fail('PR_WORKFLOW_QUERY_INCOMPLETE');rows.push(...r.rows);if(r.rows.length<200)return rows;const next=r.rows.at(-1).item_id;if(next===after)fail('PR_WORKFLOW_QUERY_REPEATED');after=next}fail('PR_WORKFLOW_QUERY_INCOMPLETE')}
export async function loadPrTeams(api,teamIds,{loadTeam=readTeamRow,repository}={}){
 if(!Array.isArray(teamIds)||!teamIds.length||teamIds.some(id=>!Number.isSafeInteger(id)||id<1)||new Set(teamIds).size!==teamIds.length)fail('INVALID_PR_TEAM_SCOPE')
 const teams=[]
 for(const id of teamIds){if(api.prGateTeam){const snapshot=await api.prGateTeam(id,repository);if(snapshot?.projectionVersion!==1||snapshot.row?.id!==id||!Array.isArray(snapshot.data?.tasks)||!Array.isArray(snapshot.data?.bugs))fail('PR_GATE_SNAPSHOT_INVALID');teams.push({...snapshot,repository});continue}const row=await loadTeam(api,id),data=JSON.parse(row.data),[policy,clock,list]=await Promise.all([api('queries','workflow.policy',{teamId:id}),api('queries','workflow.clock',{teamId:id}),flows(api,id)]);teams.push({row,data,policy:JSON.parse(firstRow(policy)?.config??'{}'),clock:firstRow(clock)?.revision,flows:list})}
 await assertPrTeamsCurrent(api,teams)
 return teams
}
export async function assertPrTeamsCurrent(api,teams){for(const t of teams){if(t.projected){const latest=await api.prGateTeam(t.row.id,t.repository);if(latest.row?.revision!==t.row.revision||latest.clock!==t.clock)fail('PR_WORK_ITEM_DATA_CHANGED');continue}const [r,c]=await Promise.all([api('queries','teams.getRevision',{id:t.row.id}),api('queries','workflow.clock',{teamId:t.row.id})]);if(firstRow(r)?.revision!==t.row.revision||firstRow(c)?.revision!==t.clock)fail('PR_WORK_ITEM_DATA_CHANGED')}}
export async function checkOnePr(api,{source,number,teamIds,actorAccount,loadTeam}){
 const repository=await source.repository(),pull=await source.pull(number),teams=await loadPrTeams(api,teamIds,{loadTeam,repository})
 const verdict=evaluatePrWorkItems({pull,repository,teams,actorAccount})
 await assertPrTeamsCurrent(api,teams)
 if(pullInputVersion(await source.pull(number))!==pullInputVersion(pull))fail('PR_CHANGED_DURING_SCAN')
 return {...verdict,repository,pullNumber:number,head:pull.head.sha,body:verdict.ok?withPrWorkItemReferences(pull.body,verdict.links):pull.body,authority:'preflight-only',instructions:'此结果只校验关联，不授予Apply、验收或归档。仓库侧必需检查负责覆盖直接手工/API创建的PR。'}
}
/** Commit status is shared by SHA: every open PR using that SHA must pass. */
export async function scanPrWorkItems(api,{source,writer,teamIds,actorBindings,branches,apply=false,loadTeam,memo=new Map()}){
 if(!branches?.length||branches.some(b=>typeof b!=='string'||!b))fail('PR_PROTECTED_BRANCH_SCOPE_REQUIRED')
 const repository=await source.repository(),initial=await source.pulls({state:'open'}),pulls=initial.filter(p=>prBranchMatches(p.base?.ref,branches)),groups=new Map()
 if(!pulls.length)await loadPrTeams(api,teamIds,{loadTeam,repository})
 for(const p of pulls){const current=await source.pull(p.number);if(p.head?.sha!==current.head?.sha)fail('PR_CHANGED_DURING_SCAN');const list=groups.get(current.head.sha)??[];list.push(current);groups.set(current.head.sha,list)}
 const results=[]
 for(const [head,list]of groups){
  const cacheKey=repository.instanceUrl+'/'+repository.repositoryId+'/'+head,inputVersion=createHash('sha256').update(JSON.stringify(list.map(pullInputVersion).sort())).digest('hex'),previous=memo.get(cacheKey)
  if(apply&&previous?.inputVersion!==inputVersion)await writer.setCommitStatus(head,{context:PR_WORK_ITEM_CONTEXT,state:'pending',description:'正在核对平台 US/BUG 关联'})
  try{
  const teams=await loadPrTeams(api,teamIds,{loadTeam,repository}),verdicts=list.map(p=>({number:p.number,...evaluatePrWorkItems({pull:p,repository,teams,actorAccount:actorBindings?.[p.user?.login],requirePlatformActor:actorBindings!==undefined,repositorySourceVerified:true})}))
  await assertPrTeamsCurrent(api,teams)
  const latest=await source.pulls({state:'open'}),sameHead=latest.filter(p=>p.head?.sha===head&&prBranchMatches(p.base?.ref,branches))
  if(sameHead.length!==list.length||sameHead.some(p=>!list.some(old=>old.number===p.number)))fail('PR_SET_CHANGED_DURING_SCAN')
  for(const p of list){if(pullInputVersion(await source.pull(p.number))!==pullInputVersion(p))fail('PR_CHANGED_DURING_SCAN')}
  const valid=verdicts.every(v=>v.ok),description=valid?'US/BUG关联有效：'+[...new Set(verdicts.flatMap(v=>v.links.map(l=>l.key)))].join('、'):verdicts.filter(v=>!v.ok).map(v=>'#'+v.number+' '+v.reason).join('; ')
  const status=valid?'success':'failure',summary=description.slice(0,255)
  if(apply&&(previous?.inputVersion!==inputVersion||previous?.status!==status||previous?.description!==summary))await writer.setCommitStatus(head,{context:PR_WORK_ITEM_CONTEXT,state:status,description:summary})
  if(apply)memo.set(cacheKey,{inputVersion,status,description:summary})
  results.push({head,ok:valid,pulls:verdicts})
  }catch(error){if(apply){if(previous?.status!=='error')await writer.setCommitStatus(head,{context:PR_WORK_ITEM_CONTEXT,state:'error',description:'平台或 PR 输入已变化，等待重新核对'});memo.set(cacheKey,{inputVersion,status:'error'})}throw error}
 }
 return {ok:results.every(r=>r.ok),dryRun:!apply,context:PR_WORK_ITEM_CONTEXT,repository:repository.repository,results}
}
