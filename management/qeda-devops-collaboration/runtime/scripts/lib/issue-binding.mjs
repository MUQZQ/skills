import {readTeamRow} from '../team-reader.mjs'
import {persistTeamData} from '../team-writer.mjs'
import {createGiteaWriter} from './gitea-write-io.mjs'
import {businessItem,bindExistingIssue,collaborationContext} from './devops-collaboration.mjs'
import {parseRepository,fail,DEFAULT_REPOSITORY} from './gitea-sync-common.mjs'
import {withRepositoryLock} from './sync-lock.mjs'

export async function bindIssue(api,teamId,itemId,issueUrl,{apply=false,loadTeam=readTeamRow,persist=persistTeamData,writerFactory=createGiteaWriter,withLock=withRepositoryLock}={}){
 const url=new URL(issueUrl),number=Number(/\/issues\/(\d+)\/?$/.exec(url.pathname)?.[1])
 if(!Number.isSafeInteger(number)||number<=0||url.username||url.password||url.search||url.hash)fail('INVALID_ISSUE_URL')
 const configured=parseRepository(url.origin+url.pathname.replace(/\/issues\/\d+\/?$/,''))
 const writer=writerFactory(configured,{readToken:process.env.GITEA_TOKEN||process.env.GITEA_WRITE_TOKEN||''})
 const execute=async()=>{
  const row=await loadTeam(api,teamId),data=JSON.parse(row.data),item=businessItem(data,itemId)
  const reply=await api('queries','workflow.policy',{teamId}),policy=reply?.row??reply?.rows?.[0]??reply
  const config=policy?.config?JSON.parse(policy.config):{}
  const allowed=[config.repositoryUrl??process.env.GITEA_URL??DEFAULT_REPOSITORY,...config.allowedRepositories??[]].map(parseRepository)
  if(!allowed.some(ref=>ref.instanceUrl===configured.instanceUrl&&ref.repository.toLowerCase()===configured.repository.toLowerCase()))fail('UNAPPROVED_ISSUE_REPOSITORY')
  const ref=await writer.repository(),issue=await writer.getIssue(number)
  const owners=await api('queries','workflow.issueOwners',{instanceUrl:ref.instanceUrl,repository:ref.repository,issueId:issue.id})
  if((owners.rows??[]).some(owner=>owner.team_id!==teamId||owner.item_id!==item.id))fail('ISSUE_ALREADY_BOUND_ELSEWHERE')
  const next=bindExistingIssue(data,item,issue,ref,teamId)
  if(apply)await persist(api,row,next)
  return {ok:true,teamId,applied:apply,dryRun:!apply,...collaborationContext(next,businessItem(next,item.id))}
 }
 return apply?withLock(api,configured,teamId,execute):execute()
}
