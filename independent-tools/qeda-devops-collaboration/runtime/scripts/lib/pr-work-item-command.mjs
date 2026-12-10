import {readFileSync} from 'node:fs'
import {options,teamNumber,parseRepository,fail,DEFAULT_REPOSITORY} from './gitea-sync-common.mjs'
import {createGiteaSource} from './gitea-sync-io.mjs'
import {firstRow} from './business-events.mjs'
import {loadPrTeams,checkOnePr} from './pr-work-item-check.mjs'
import {evaluatePrWorkItems,withPrWorkItemReferences} from './pr-work-item-gate.mjs'
export const prWorkItemActions=['prepare-pr','check-pr']
export async function runPrWorkItemCommand(api,action,args,deps={}){
 const opts=options(args),teamId=teamNumber(opts.value('team-id'))
 if(opts.flag('apply'))fail('PR_PREFLIGHT_IS_READ_ONLY')
 const actor=firstRow(await api('queries','workflow.identity',{}))?.account;if(!actor)fail('PR_ACTOR_NOT_VERIFIED')
 const policy=JSON.parse(firstRow(await api('queries','workflow.policy',{teamId}))?.config??'{}')
 const configured=parseRepository(opts.value('repository',policy.repositoryUrl??DEFAULT_REPOSITORY))
 const source=deps.source??createGiteaSource(configured,{token:process.env.GITEA_TOKEN??''})
 if(action==='check-pr'){
  const user=await source.currentUser()
  const number=Number(opts.value('pr'));if(!Number.isSafeInteger(number)||number<1)fail('INVALID_PULL_NUMBER')
  const actual=await source.pull(number)
  if(actual.user?.login!==user.login)fail('PR_AUTHOR_DIFFERS_FROM_CURRENT_GITEA_ACCOUNT')
  return {readOnly:true,...await checkOnePr(api,{source,number,teamIds:[teamId],actorAccount:actor,loadTeam:deps.loadTeam})}
 }
 const file=opts.value('file');if(!file)fail('PR_INPUT_FILE_REQUIRED')
 const input=JSON.parse(readFileSync(file,'utf8'))
 if(!input||typeof input!=='object'||typeof input.title!=='string'||!input.title.trim()||typeof input.body!=='string'||typeof input.base!=='string'||!input.base.trim()||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(input.headSha??''))fail('INVALID_PR_INPUT')
 const teams=await loadPrTeams(api,[teamId],{loadTeam:deps.loadTeam})
 // Preparation does not act as a Gitea user. Reuse verified source metadata so
 // an Agent needs only its existing LocalApp login to prepare the association.
 const known=[...teams[0].data.tasks,...teams[0].data.bugs??[]].map(i=>i.externalIssue??i.gitea??i).filter(r=>r.instanceUrl===configured.instanceUrl&&r.repository?.toLowerCase()===configured.repository.toLowerCase()&&Number.isSafeInteger(r.repositoryId)&&r.repositoryId>0)
 const ids=[...new Set(known.map(r=>r.repositoryId))]
 const repository=!deps.source&&!process.env.GITEA_TOKEN&&ids.length===1?{...configured,repositoryId:ids[0]}:await source.repository()
 const id=opts.value('id',undefined)
 let body=input.body
 if(id){const matches=[...teams[0].data.tasks,...teams[0].data.bugs??[]].filter(i=>i.id===id||i.requirementKey===id||i.bugKey===id);if(matches.length!==1)fail('PR_WORK_ITEM_NOT_FOUND');const item=matches[0];body=withPrWorkItemReferences(body,[{reference:`qedawork:${teamId}:${teams[0].data.bugs?.some(b=>b.id===item.id)?item.bugKey:item.requirementKey}`}])}
 const verdict=evaluatePrWorkItems({pull:{number:1,title:input.title,body,head:{sha:input.headSha},base:{ref:input.base,repo:{id:repository.repositoryId}},state:'open'},repository,teams,actorAccount:actor})
 return {...verdict,readOnly:true,authority:'preflight-only',prepared:verdict.ok?{title:input.title,body:withPrWorkItemReferences(body,verdict.links),base:input.base,headSha:input.headSha}:null,scope:'PR关联检查；不创建PR、不改业务单、不授予原生授权'}
}
