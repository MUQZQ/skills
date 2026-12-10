import {createHash} from 'node:crypto'
import {parseWorkItemKey,WORK_ITEM_KEY_SOURCE,workItemKeysInText} from '../../integrations/business-key.mjs'
import {issueNumbersFromPr,taskIssueNumber} from '../sync-gitea-pr-links.mjs'
import {parseRepository} from './gitea-sync-common.mjs'

export const PR_WORK_ITEM_CONTEXT='qedadevops/work-item'
export function prBranchMatches(branch,patterns){return patterns.some(p=>new RegExp('^'+p.replace(/[.+^${}()|[\]\\]/g,'\\$&').replaceAll('*','.*').replaceAll('?','.')+'$').test(branch??''))}
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const keyOf=x=>x.kind==='BUG'?x.item.bugKey:x.item.requirementKey
export const pullInputVersion=p=>hash({number:p.number,head:p.head?.sha,base:p.base?.ref,baseRepo:p.base?.repo?.id,title:p.title??'',body:p.body??'',author:p.user?.login,state:p.state})
const repoEquals=(url,ref)=>{try{const r=parseRepository(url);return r.instanceUrl===ref.instanceUrl&&r.repository.toLowerCase()===ref.repository.toLowerCase()}catch{return false}}
function references(pull){
 const text=String(pull.body??'').replace(/```[\s\S]*?```/g,''),refs=[]
 for(const m of text.matchAll(new RegExp('\\bqedawork:(\\d+):('+WORK_ITEM_KEY_SOURCE+')\\b','g')))refs.push({teamId:Number(m[1]),key:m[2]})
 const teams=[...new Set([...text.matchAll(/^\s*关联团队\s*[：:]\s*(\d+)\s*$/gm)].map(m=>Number(m[1])))]
 for(const line of text.split(/\r?\n/))if(/^\s*(?:关联(?:工作项|需求|缺陷|US|BUG)|Work item)\s*[：:]/i.test(line)){
  const bare=line.replace(new RegExp('qedawork:\\d+:'+WORK_ITEM_KEY_SOURCE+'\\b','g'),'')
  for(const key of workItemKeysInText(bare))refs.push({teamId:teams.length===1?teams[0]:null,key})
 }
 return {refs,ambiguousTeam:teams.length>1}
}
/** Pure verdict over complete, authorized snapshots. Never creates a work item or a decision. */
export function evaluatePrWorkItems({pull,repository,teams,actorAccount,repositorySourceVerified=false,requirePlatformActor=true}){
 const reject=reason=>({ok:false,reason,links:[],inputVersion:pullInputVersion(pull)})
 if(!pull||!Number.isSafeInteger(pull.number)||pull.number<1||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(pull.head?.sha??'')||pull.base?.repo?.id!==repository.repositoryId)return reject('PR_REPOSITORY_OR_HEAD_INVALID')
 const realRepositorySource=repositorySourceVerified&&Number.isSafeInteger(pull.id)&&pull.id>0
 if(requirePlatformActor?!actorAccount:!realRepositorySource)return reject('PR_ACTOR_NOT_VERIFIED')
 const {refs,ambiguousTeam}=references(pull);if(ambiguousTeam)return reject('PR_TEAM_AMBIGUOUS')
 const items=teams.flatMap(t=>[...(t.data.tasks??[]),...(t.data.bugs??[])].map(item=>({team:t,item,kind:t.data.bugs?.some(b=>b.id===item.id)?'BUG':item.kind??parseWorkItemKey(item.requirementKey)?.kind})))
 const selected=[]
 if(refs.length){
  for(const ref of refs){if(ref.teamId===null)return reject('PR_TEAM_REQUIRED');if(!['US','BUG'].includes(parseWorkItemKey(ref.key)?.kind))return reject('PR_REQUIRES_US_OR_BUG')
   const matches=items.filter(x=>x.team.row.id===ref.teamId&&keyOf(x)===ref.key)
   if(matches.length!==1)return reject(matches.length?'PR_WORK_ITEM_AMBIGUOUS':'PR_WORK_ITEM_NOT_FOUND')
   selected.push(matches[0])
  }
 }else{
  const issueNumbers=issueNumbersFromPr(pull,repository)
  for(const number of issueNumbers){const matches=items.filter(x=>taskIssueNumber(x.item,repository)===number)
   if(matches.length>1)return reject('PR_ISSUE_MAPPING_AMBIGUOUS')
   if(matches.length===1)selected.push(matches[0])
  }
 }
 if(!selected.length)return reject('PR_WORK_ITEM_REQUIRED')
 const links=[]
 for(const {team,item,kind}of selected){
  const key=kind==='BUG'?item.bugKey:item.requirementKey
  if(!['US','BUG'].includes(kind)||parseWorkItemKey(key)?.kind!==kind)return reject('PR_REQUIRES_US_OR_BUG')
  const flow=team.flows?.find(f=>f.item_id===item.id),state=typeof flow?.state==='string'?JSON.parse(flow.state):flow?.state??{},options=typeof flow?.options==='string'?JSON.parse(flow.options):flow?.options??{}
  const closed=kind==='BUG'?item.status==='closed':team.data.stages?.some(s=>s.id===item.stageId&&s.isDone)
  if(item.workflowCancelled||item.requirementStatus==='cancelled'||item.releaseVersion||closed||options.removalRequested||['cancelled','completed'].includes(state.phase))return reject('PR_WORK_ITEM_INACTIVE')
  const source=item.externalIssue??item.gitea??(kind==='BUG'?item:null)
  if(source?.repository&&(!repoEquals(source.instanceUrl+'/'+source.repository,repository)||source.repositoryId&&source.repositoryId!==repository.repositoryId))return reject('PR_WORK_ITEM_REPOSITORY_MISMATCH')
  if(!source?.repository){const url=item.sdd?.native?.repositoryUrl??team.policy.repositoryUrl;if(!repoEquals(url,repository))return reject('PR_WORK_ITEM_REPOSITORY_MISMATCH')}
  const editors=typeof team.row.editors==='string'?JSON.parse(team.row.editors):team.row.editors??[],manager=team.row.owner===actorAccount||editors.includes(actorAccount)
  // A source reference does not edit, reassign, accept or authorize the work.
  // Authenticated platform readers may prepare references to a colleague's US;
  // the repository service uses Gitea's actual PR author, not a second edit grant.
  const member=team.data.members?.some(m=>m.accountId===actorAccount)
  if(requirePlatformActor&&!manager&&!member)return reject('PR_WORK_ITEM_FORBIDDEN')
  if(flow?.enabled&&(flow.source_revision!==team.row.revision||flow.source_clock!==team.clock))return reject('PR_WORKFLOW_PENDING')
  if(flow?.enabled&&['held','returned','change-returned','scope-upgrade','ccb'].includes(state.phase))return reject('PR_BUSINESS_DECISION_PENDING')
  // Match execution_contract.py: a retained disabled flow is existing history;
  // enrollment alone must not retrospectively require a new approval marker.
  const managed=Boolean(item.workflowManaged||flow?.enabled||team.policy.linkedNativeEnabled===true&&!flow)
  if(kind==='US'&&managed){
   if(item.executionMode==='native'){if(!item.fastUsAdmission?.actor||item.fastUsAdmission.revoked)return reject('PR_US_NOT_ADMITTED')}
   else{const parent=team.flows?.find(f=>f.item_id===item.parentId),ps=typeof parent?.state==='string'?JSON.parse(parent.state):parent?.state
    if(!parent?.enabled||parent.source_revision!==team.row.revision||parent.source_clock!==team.clock||ps?.phase!=='baselined'||!ps.baselineVersion)return reject('PR_US_NOT_ADMITTED')}
  }
  if(!links.some(l=>l.teamId===team.row.id&&l.itemId===item.id))links.push({teamId:team.row.id,itemId:item.id,key,kind,reference:`qedawork:${team.row.id}:${key}`,sourceRevision:team.row.revision})
 }
 return {ok:true,reason:'PR_WORK_ITEM_VALID',links,resolvedFrom:refs.length?'explicit':'issue-mapping',inputVersion:pullInputVersion(pull)}
}
export function withPrWorkItemReferences(body,links){
 const text=String(body??''),missing=links.filter(l=>!text.includes(l.reference))
 return missing.length?text.trimEnd()+'\n\n关联工作项：'+missing.map(l=>l.reference).join('、')+'\n':text
}
