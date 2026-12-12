import {processTeamEvents,firstRow} from './business-events.mjs'
import {readTeamRow} from '../team-reader.mjs'
import {main as syncRequirements} from '../sync-requirements-to-gitea.mjs'
import {main as syncBugs} from '../sync-bugs-to-gitea.mjs'
import {DEFAULT_REPOSITORY,sanitizedError} from './gitea-sync-common.mjs'
import {versionOf} from './business-workflow.mjs'
import {bindIssue} from './issue-binding.mjs'
import {registerSdd} from './sdd-registration.mjs'
import {registerRequirement} from './requirement-registration.mjs'

/** Deterministic dispatch, shared by on-demand calls and the non-AI event worker. */
export async function advanceBusiness(api,teamId,{apply=true,executeActions=true,syncIssue,bindExisting=bindIssue,register=registerSdd,registerRequirement:registerRequirementFn=registerRequirement,process=processTeamEvents,...deps}={}){
  const notifications=[],attempted=new Set()
  let result
  for(let pass=0;pass<6;pass++){
    result=await process(api,teamId,{apply,...deps});notifications.push(...result.notifications??[])
    if(!apply||!executeActions||result.workerRequired||result.pending)break
    const actions=(result.actions??[]).filter(a=>a.actor==='system'&&['sync-issue','bind-existing-issue','connect-sdd','connect-requirement'].includes(a.action)&&!attempted.has(a.itemId+':'+a.action))
    if(!actions.length)break
    const row=await (deps.loadTeam??readTeamRow)(api,teamId),data=JSON.parse(row.data)
    const policy=firstRow(await api('queries','workflow.policy',{teamId}))
    const repository=policy?JSON.parse(policy.config).repositoryUrl:undefined
    for(const action of actions){
      attempted.add(action.itemId+':'+action.action)
      const item=[...data.tasks,...(data.bugs??[])].find(x=>x.id===action.itemId)
      if(!item)continue
      try{
        if(action.action==='connect-requirement'){
          await registerRequirementFn(api,teamId,item.id)
        }else if(action.action==='connect-sdd'){
          await register(api,teamId,item.id)
        }else if(action.action==='bind-existing-issue'){
          const flow=firstRow(await api('queries','workflow.get',{teamId,itemId:item.id}))
          await bindExisting(api,teamId,item.id,JSON.parse(flow.options).bindingUrl,{apply:true})
        }else if(syncIssue)await syncIssue(item)
        else{
          const args=['--team-id',String(teamId),'--business-id',item.id,'--url',repository??processEnvRepository(),'--apply']
          const sync=item.kind==='US'?syncRequirements:syncBugs
          const synced=await sync(args,{api,log:()=>{}})
          if(synced.counts?.conflicts)throw Object.assign(new Error('ISSUE_CONFLICT'),{code:'ISSUE_CONFLICT'})
        }
      }catch(error){
        if(['SYNC_BUSY','DEVOPS_CONTEXT_PENDING','SDD_FACT_CONFLICT','SDD_FACT_RETRY_PENDING'].includes(error.code))continue
        const reason=sanitizedError(error),subjectVersion=versionOf({action:item.id,reason}),noticeId=versionOf({teamId,itemId:item.id,reason})
        const clock=firstRow(await api('queries','workflow.clock',{teamId}))?.revision
        const fresh=await (deps.loadTeam??readTeamRow)(api,teamId)
        const created=await api('mutations','workflow.notice',{teamId,itemId:item.id,noticeId,category:'exception',reason,subjectVersion,sourceRevision:fresh.revision,sourceClock:clock})
        if(created?.changes===1)notifications.push({itemId:item.id,category:'exception',reason,subjectVersion})
      }
    }
  }
  return {...result,notifications}
}
function processEnvRepository(){return globalThis.process.env.GITEA_URL??DEFAULT_REPOSITORY}
