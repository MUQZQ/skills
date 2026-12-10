#!/usr/bin/env node
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {readTeamRow} from './team-reader.mjs'
import {persistTeamData} from './team-writer.mjs'
import {createPlatformApi,createGiteaSource} from './lib/gitea-sync-io.mjs'
import {parseRepository,DEFAULT_REPOSITORY,equal,mergeHealth,emptyCounts,fail,sanitizedError,options,teamNumber,isMain} from './lib/gitea-sync-common.mjs'
import {buildPullRequestIndex,buildPullRequestKeyIndex,applyPullRequestLinks} from './sync-gitea-pr-links.mjs'
import {main as syncSdd} from './sync-sdd-to-team.mjs'
import {processTeamEvents} from './lib/business-events.mjs'
import {registerActualReleases} from './lib/release-auto-registration.mjs'
import {registerRequirement} from './lib/requirement-registration.mjs'
const execute=promisify(execFile)
const first=r=>r?.row??r?.rows?.[0]
async function flowsOf(api,teamId){const rows=[];let after='';for(let i=0;i<100;i++){const page=await api('queries','workflow.list',{teamId,after,limit:200});rows.push(...page.rows);if(page.rows.length<200)return rows;const next=page.rows.at(-1).item_id;if(next===after)fail('WORKFLOW_REPEATED_PAGE');after=next}fail('WORKFLOW_PAGE_LIMIT')}
export async function syncManagedFacts(api,teamId,{apply=true,sourceFactory=createGiteaSource,persist=persistTeamData,loadTeam=readTeamRow,delivery,fetchImpl=fetch,refreshRequirement=registerRequirement}={}){
 const flows=await flowsOf(api,teamId),enabled=new Set(flows.filter(f=>f.enabled===1).map(f=>f.item_id))
 if(!enabled.size)return {ok:true,idle:true,steps:[]}
 const row=await loadTeam(api,teamId),data=JSON.parse(row.data),policy=first(await api('queries','workflow.policy',{teamId})),config=policy?JSON.parse(policy.config):{}
 const allowed=[config.repositoryUrl??DEFAULT_REPOSITORY,...config.allowedRepositories??[]].map(parseRepository),groups=new Map()
 for(const item of [...data.tasks,...data.bugs??[]]){
  if(!enabled.has(item.id))continue
  const ref=item.externalIssue??item.gitea??item
  if(!ref.issueId||!ref.instanceUrl||!ref.repository)continue
  const approved=allowed.find(a=>a.instanceUrl===ref.instanceUrl&&a.repository.toLowerCase()===ref.repository.toLowerCase())
  if(!approved)fail('UNAPPROVED_ISSUE_REPOSITORY')
  const key=approved.instanceUrl+'/'+approved.repository.toLowerCase();const group=groups.get(key)??{configured:approved,ids:[]};group.ids.push(item.id);groups.set(key,group)
 }
 const steps=[],sources=[],notifications=[]
 for(const group of groups.values()){
  let ref=group.configured,before,channel='managed-pulls'
  try{
   before=await loadTeam(api,teamId);const snapshot=JSON.parse(before.data)
   const source=sourceFactory(ref,{token:process.env.GITEA_TOKEN??'',fetchImpl});ref=await source.repository()
   const selected=[...snapshot.tasks,...snapshot.bugs??[]].filter(i=>group.ids.includes(i.id))
   const pulls=await source.pulls({state:'all'})
   const index=buildPullRequestIndex(pulls,ref),keyIndex=buildPullRequestKeyIndex(pulls,ref,teamId,new Set()),projection=applyPullRequestLinks(selected,index,ref,keyIndex),byId=new Map(projection.tasks.map(t=>[t.id,t]))
   const updated={...snapshot,tasks:snapshot.tasks.map(t=>byId.get(t.id)??t),bugs:(snapshot.bugs??[]).map(t=>byId.get(t.id)??t)}
   const health=(snapshot.syncHealth??[]).find(h=>h.kind==='managed-pulls'&&h.instanceUrl===ref.instanceUrl&&h.repository.toLowerCase()===ref.repository.toLowerCase())
   if(apply&&(projection.updated||health?.status!=='success'))await persist(api,before,mergeHealth(updated,{kind:'managed-pulls',ref,attemptedAt:new Date().toISOString(),counts:{...emptyCounts(),updated:projection.updated}}))
   steps.push({kind:'pulls',repository:ref.repository,ok:true,updated:projection.updated});sources.push({ref,source})
   if(apply&&process.env.GITEA_TOKEN){
    channel='managed-delivery';before=await loadTeam(api,teamId)
    if(delivery)await delivery(ref)
    else await execute(process.execPath,[fileURLToPath(new URL('./sync-gitea-delivery.mjs',import.meta.url)),'--team-id',String(teamId),'--repo',ref.instanceUrl+'/'+ref.repository,'--since-days','3','--deploy-workflow','(?!)','--no-commit-dates','--apply'],{env:process.env,encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024})
    steps.push({kind:'delivery',repository:ref.repository,ok:true})
    before=await loadTeam(api,teamId)
    const state=JSON.parse(before.data),previous=(state.syncHealth??[]).find(h=>h.kind===channel&&h.instanceUrl===ref.instanceUrl&&h.repository===ref.repository)
    if(previous?.status!=='success')await persist(api,before,mergeHealth(state,{kind:channel,ref,attemptedAt:new Date().toISOString(),counts:emptyCounts()}))
   }
  }catch(error){
   if(['TEAM_CONFLICT','PLATFORM_HTTP_409'].includes(error.code)||error.status===409){steps.push({kind:'pulls',pending:true});continue}
   const reason=sanitizedError(error);steps.push({kind:'source',repository:ref.repository,ok:false,reason})
   if(apply&&before){const snapshot=JSON.parse(before.data),old=(snapshot.syncHealth??[]).find(h=>h.kind===channel&&h.instanceUrl===ref.instanceUrl&&h.repository===ref.repository);if(old?.status!=='error'||old.error!==reason){try{await persist(api,before,mergeHealth(snapshot,{kind:channel,ref,attemptedAt:new Date().toISOString(),counts:emptyCounts(),error}))}catch{/* A newer snapshot wins; the next source poll re-reads. */}}}
  }
 }
 if(apply){
  const currentRow=await loadTeam(api,teamId),currentData=JSON.parse(currentRow.data)
  for(const item of currentData.tasks.filter(i=>enabled.has(i.id)&&i.kind==='RR'&&i.platformRequirements===true)){
   try{await refreshRequirement(api,teamId,item.id);steps.push({kind:'requirement-source',itemId:item.id,ok:true})}
   catch(error){steps.push({kind:'requirement-source',itemId:item.id,ok:false,reason:sanitizedError(error)})}
  }
  for(const item of [...currentData.tasks,...currentData.bugs??[]].filter(i=>enabled.has(i.id)&&i.sdd&&(!i.sdd.completed||i.sdd.sourceKind==='project'&&i.workflowPhase!=='completed'))){
   try{await syncSdd(['--team-id',String(teamId),'--business-id',item.id,'--user-api','--apply'],{api,loadTeam})}
   catch(error){steps.push({kind:'sdd',itemId:item.id,ok:false,reason:sanitizedError(error)})}
  }
  notifications.push(...(await processTeamEvents(api,teamId)).notifications??[])
  if(config.automaticReleaseRegistration===true){
   const current=await flowsOf(api,teamId)
   for(const {ref,source} of sources){
    try{
     const result=await registerActualReleases(api,teamId,ref,await source.releases(),{source,flows:current,loadTeam,persist,fetchImpl})
     steps.push({kind:'release-registration',repository:ref.repository,ok:result.errors===0,...result})
    }catch(error){steps.push({kind:'release-registration',repository:ref.repository,ok:false,reason:sanitizedError(error)})}
   }
  }
  notifications.push(...(await processTeamEvents(api,teamId)).notifications??[])
 }
 return {ok:steps.every(s=>s.ok!==false),steps,notifications:[...new Map(notifications.map(n=>[n.id??n.itemId+':'+n.reason+':'+n.subjectVersion,n])).values()]}
}
if(isMain(import.meta.url)){const args=options(process.argv.slice(2)),teamId=teamNumber(args.value('team-id'));const api=createPlatformApi({server:process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com',key:process.env.QEDAWORK_API_KEY??''});syncManagedFacts(api,teamId,{apply:args.flag('apply')}).then(result=>{console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1}).catch(error=>{console.error(JSON.stringify({ok:false,error:sanitizedError(error)}));process.exitCode=1})}
