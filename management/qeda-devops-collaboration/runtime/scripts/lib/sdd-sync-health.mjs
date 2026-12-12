import {readTeamRow} from '../team-reader.mjs'
import {persistTeamData} from '../team-writer.mjs'
import {businessItem,replaceBusinessItem} from './devops-collaboration.mjs'
import {writeSddFact} from './sdd-fact-writer.mjs'

/** Preserve the last successful facts and separately invalidate their use while the source is unavailable. */
export async function recordSddError(api,teamId,itemId,binding,error,{loadTeam=readTeamRow,persist}={}){
 const row=await loadTeam(api,teamId),data=JSON.parse(row.data),item=businessItem(data,itemId)
 if(!item.sdd||item.sdd.server!==binding.server||item.sdd.taskId!==binding.taskId)return
 const identity=await api('queries','workflow.identity',{}),account=identity?.row?.account??identity?.rows?.[0]?.account
 if(item.sdd.receivedBy&&item.sdd.receivedBy!==account)return
 if(binding.projectionRevision!==undefined&&(item.sdd.projectionRevision??0)!==binding.projectionRevision)return
 const allowed=['SDD_TASK_READ_FAILED','SDD_TASK_NOT_CONNECTED_TO_CHANGE','SDD_BUSINESS_REFERENCE_MISSING','SDD_BINDING_CONFLICT','INVALID_SDD_WORKFLOW','UNAPPROVED_SDD_SERVER']
 const lastError=allowed.includes(error.code)?error.code:'SDD_REFRESH_FAILED'
 if(item.sdd.lastError===lastError)return
 const sdd={...item.sdd,businessReferences:item.sdd.businessReferences??[item.requirementKey??item.bugKey??item.url??item.gitea?.url],lastError,lastAttemptAt:new Date().toISOString()}
 await writeSddFact(api,teamId,itemId,sdd,{persist,row,data:replaceBusinessItem(data,item,{...item,sdd}),expectedProjectionRevision:item.sdd.projectionRevision??0})
}
