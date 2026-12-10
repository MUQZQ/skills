import {createHash} from 'node:crypto'
import {fail} from './gitea-sync-common.mjs'

export const LINKAGE_VERSION='linked-native-v1'
export const nativeExecution=item=>item?.executionMode==='native'&&item?.linkageVersion===LINKAGE_VERSION
export const linkedWork=item=>item?.linkageVersion===LINKAGE_VERSION
export const executionOperations=['prepare','design','apply','submit-pr','publish','observe','read','archive']
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().filter(k=>value[k]!==undefined).map(k=>[k,stable(value[k])])):value
export const executionVersion=value=>createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')
export function nativeInputSet(item){
 const inputs=item.sdd?.sourceKind==='project'?item.sdd.native?.applyInputs:item.sdd?.designFlowVersion===1?item.sdd.designInputVersions:(item.sdd?.artifacts??[]).filter(a=>a.kind==='spec'||a.id==='qeda-spec'||a.id==='qeda-bug'||/\/specs\/.*\/spec\.md$/.test(a.path??''))
 return (inputs??[]).map(a=>({path:a.path,version:a.authorizationVersion??a.version})).sort((a,b)=>String(a.path).localeCompare(String(b.path)))
}
export function validateFastUs(input,rule,actor){
 const reject=code=>fail(code)
 if(!rule?.enabled||!rule.requesters?.includes(actor))reject('FAST_US_NOT_DELEGATED')
 if(!['title','design','acceptanceCriteria','sourceChannel'].every(k=>typeof input[k]==='string'&&input[k].trim()))reject('FAST_US_MATERIAL_REQUIRED')
 if(!rule.sources?.includes(input.sourceChannel)||!rule.priorities?.includes(input.priority)||!Number.isFinite(input.workload)||input.workload<=0||input.workload>rule.maxWorkload)reject('FAST_US_OUT_OF_BOUNDS')
 const scope=input.scope
 if(scope?.singlePoint!==true||['architectureChange','crossService','migration','publicApiChange','businessBehaviorChange','securityChange'].some(k=>scope[k]!==false))reject('FAST_US_SCOPE_UNKNOWN_OR_OUT_OF_BOUNDS')
 if(!Array.isArray(input.evidence)||!input.evidence.length||input.evidence.some(e=>typeof e!=='string'||!e.trim()))reject('FAST_US_EVIDENCE_REQUIRED')
 return true
}
/** One read-only authoritative check; no confirmation, fallback identity or enrollment. */
export async function checkExecution(api,teamId,itemId,{operation='prepare',inputVersion}={}){
 if(!executionOperations.includes(operation))fail('UNKNOWN_EXECUTION_OPERATION')
 const response=await api('queries','workflow.executionContext',{teamId,itemId,operation,...(inputVersion?{inputVersion}:{})})
 const row=response?.row??response?.rows?.[0]
 if(!row)fail('EXECUTION_CONTEXT_UNAVAILABLE')
 const context=typeof row.context==='string'?JSON.parse(row.context):row.context??row
 if(context.allowed!==true)fail(/^[A-Z][A-Z0-9_]{1,99}$/.test(context.reason??'')?context.reason:'EXECUTION_NOT_ALLOWED')
 return context
}
