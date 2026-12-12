import {fail,equal} from './gitea-sync-common.mjs'
export function sameSddFacts(a,b){
 const strip=value=>{const {observedAt,lastAttemptAt,receivedAt,receivedBy,projectionRevision,taskId,role,observationMode,observerAccount,serverVerifiedCompletion,serverVerifiedAt,...rest}=value??{};return rest}
 return equal(strip(a),strip(b))
}
/** A developer may publish source facts for their own work; no whole-team write/key sharing. */
export async function writeSddFact(api,teamId,itemId,sdd,{persist,row,data,expectedProjectionRevision=0}={}){
 if(persist){await persist(api,row,data);return}
 let result
 try{result=await api('mutations','workflow.setSddFact',{teamId,itemId,sdd:JSON.stringify(sdd),expectedProjectionRevision,expectedExecutionCycle:sdd.executionCycle??1})}
 catch(error){if(error.code!=='PLATFORM_HTTP_409'&&error.status!==409)throw error;result={changes:0}}
 if(result?.changes!==1){
   const response=await api('queries','workflow.currentSdd',{teamId,itemId}),stored=response?.row??response?.rows?.[0]
   const current=stored?.sdd?JSON.parse(stored.sdd):null
   if((current?.projectionRevision??0)!==expectedProjectionRevision)fail('SDD_FACT_CONFLICT')
   fail('SDD_FACT_WRITE_REJECTED')
 }
}
