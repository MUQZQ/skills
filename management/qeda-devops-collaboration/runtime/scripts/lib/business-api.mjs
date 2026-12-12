import {decodeFlow,firstRow,processTeamEvents} from './business-events.mjs'
import {advanceBusiness} from './business-automation.mjs'
import {equal,fail} from './gitea-sync-common.mjs'

export const HUMAN_DECISIONS=['scope','rat','walkthrough','reverse','tmg','ccb','acceptance']
export const TECHNICAL_RECORDS=['assessment','verification']
export function validateDecision(kind,payload){
  if(!payload||typeof payload!=='object'||Array.isArray(payload))fail('INVALID_BUSINESS_PAYLOAD')
  const choices={scope:['confirm','return'],rat:['accept','hold','return'],walkthrough:['confirm','return'],reverse:['confirm','return'],tmg:['approve','reject'],ccb:['approve','reject'],acceptance:['accept','reject']}
  if(choices[kind]&&!choices[kind].includes(payload.decision))fail('INVALID_BUSINESS_DECISION')
  if(kind==='reverse'&&payload.decision==='confirm'&&payload.authorizeApply!==true)fail('REVERSE_MUST_EXPLICITLY_AUTHORIZE_APPLY')
  if(kind==='assessment'&&['architectureChange','internalDecisionUnresolved'].some(key=>typeof payload[key]!=='boolean'))fail('INVALID_ARCHITECTURE_ASSESSMENT')
  if(kind==='verification'){
    if(typeof payload.passed!=='boolean'||!Array.isArray(payload.commits)||!payload.commits.length||payload.commits.some(x=>!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x)))fail('INVALID_VERIFICATION_COMMITS')
    if(!Array.isArray(payload.tests)||!payload.tests.length||payload.tests.some(t=>typeof t.command!=='string'||!t.command.trim()||!Number.isInteger(t.exitCode)||(payload.passed&&t.exitCode!==0)))fail('INVALID_VERIFICATION_RESULTS')
  }
  if(![...HUMAN_DECISIONS,...TECHNICAL_RECORDS].includes(kind))fail('UNKNOWN_BUSINESS_RECORD')
}

/** Actor and timestamp are assigned by the platform, never by the Agent. */
export async function recordDecision(api,{teamId,itemId,kind,payload,requestId,subjectVersion,apply=false},deps={}){
  validateDecision(kind,payload)
  if(!/^[A-Za-z0-9._-]{1,100}$/.test(requestId??''))fail('INVALID_BUSINESS_REQUEST_ID')
  if(!/^[a-f0-9]{64}$/.test(subjectVersion??''))fail('EXPLICIT_SUBJECT_VERSION_REQUIRED')
  const prior=firstRow(await api('queries','workflow.receipt',{teamId,requestId}))
  if(prior){
    if(prior.item_id!==itemId||prior.kind!==kind||prior.subject_version!==subjectVersion||!equal(JSON.parse(prior.payload),payload))fail('BUSINESS_REQUEST_ID_CONFLICT')
    return {ok:true,replayed:true,receipt:prior}
  }
  let flow=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId})))
  if(!flow?.enabled||flow.state.decisionScopes?.[kind]!==subjectVersion)fail('BUSINESS_CONFIRMATION_STALE')
  if(!apply)return {ok:true,dryRun:true,itemId,kind,requestId,subjectVersion,payload,scope:flow.state}
  let written=false
  for(let attempt=0;attempt<3;attempt++){
    if(flow?.state.decisionScopes?.[kind]!==subjectVersion)fail('BUSINESS_CONFIRMATION_STALE')
    const result=await api('mutations','workflow.record',{teamId,itemId,kind,payload:JSON.stringify(payload),requestId,subjectVersion,expectedRevision:flow.revision})
    if(result?.changes===1){written=true;break}
    const already=firstRow(await api('queries','workflow.receipt',{teamId,requestId}))
    if(already){
      if(already.item_id!==itemId||already.kind!==kind||already.subject_version!==subjectVersion||!equal(JSON.parse(already.payload),payload))fail('BUSINESS_REQUEST_ID_CONFLICT')
      return {ok:true,replayed:true,receipt:already}
    }
    const fresh=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId})))
    if(fresh?.state.decisionScopes?.[kind]!==subjectVersion)fail('BUSINESS_CONFIRMATION_STALE')
    if(fresh.revision!==flow.revision){flow=fresh;continue}
    const clock=firstRow(await api('queries','workflow.clock',{teamId}))?.revision
    if(clock!==fresh.source_clock){
      const refreshed=await (deps.refresh??processTeamEvents)(api,teamId)
      if(refreshed.workerRequired||refreshed.pending)fail('BUSINESS_CONFIRMATION_RETRY_PENDING')
      flow=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId})))
      continue
    }
    fail('BUSINESS_CONFIRMATION_REJECTED')
  }
  if(!written)fail('BUSINESS_CONFIRMATION_RETRY_PENDING')
  const receipt=firstRow(await api('queries','workflow.receipt',{teamId,requestId}))
  if(!receipt)fail('BUSINESS_RECEIPT_NOT_READABLE')
  const advanced=await (deps.process??advanceBusiness)(api,teamId)
  return {ok:true,receipt,advancement:advanced}
}
