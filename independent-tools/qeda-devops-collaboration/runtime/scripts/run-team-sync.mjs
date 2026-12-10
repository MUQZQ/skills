#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { isMain, options, teamNumber } from './lib/gitea-sync-common.mjs'

/** Scheduled and on-demand runs use these exact scripts; no second Issue writer. */
export function runTeamSync(args=process.argv.slice(2), deps={}) {
  const opts=options(args),teamId=teamNumber(opts.value('team-id'))
  const apply=opts.flag('apply'),outbound=opts.flag('outbound')
  const env=deps.env??process.env
  const invoke=deps.invoke??((script,scriptArgs)=>spawnSync(process.execPath,[fileURLToPath(new URL(script,import.meta.url)),...scriptArgs],{env,encoding:'utf8',timeout:180000,maxBuffer:8*1024*1024}))
  const base=['--team-id',String(teamId)]
  const distribution=[]
  for(const name of ['exclude-matched-in','adopt-from'])if(opts.value(name,undefined)!==undefined)distribution.push('--'+name,String(teamNumber(opts.value(name))))
  if(opts.flag('only-matched'))distribution.push('--only-matched')
  const issueArgs=[...base,...distribution,...(apply?[]:['--dry-run'])]
  const pullArgs=[...base,'--no-backup',...(apply?['--apply']:[])]
  const url=opts.value('url',undefined)
  if(url){issueArgs.push('--url',url);pullArgs.push('--repo',url)}
  const businessArgs=[...base,'--no-actions',...(apply?['--apply']:[])]
  const steps=[['issues','sync-gitea-to-team.mjs',issueArgs],['pulls','sync-gitea-pr-links.mjs',pullArgs],['sdd','sync-sdd-to-team.mjs',[...base,...(apply?['--apply']:[])]]]
  if(opts.flag('delivery')){
    if(env.GITEA_TOKEN)steps.push(['delivery','sync-gitea-delivery.mjs',[...base,...(url?['--repo',url]:[]),'--no-commit-dates',...(apply?['--apply']:[])]])
    else steps.push(['delivery',null,[]])
  }
  steps.push(['business','business-worker.mjs',businessArgs])
  const results=[]
  for(const [kind,script,scriptArgs] of steps){
    if(!script){results.push({kind,status:'skipped',reason:'GITEA_TOKEN_NOT_CONFIGURED'});continue}
    let result=invoke(script,scriptArgs),retried=false
    if(result.status!==0&&['issues','pulls','sdd','business'].includes(kind)&&/Team changed during read|TEAM_CONFLICT|revision conflict/.test(result.stderr??'')){
      result=invoke(script,scriptArgs);retried=true
    }
    let report
    try{report=JSON.parse(result.stdout)}catch{/* inbound scripts also emit text */}
    results.push({kind,status:result.status!==0?'failed':report?.status==='skipped'?'skipped':'success',reason:report?.reason,retried,notifications:report?.notifications??[],exitCode:result.status??1,output:result.stdout??'',error:result.error?'CHILD_EXECUTION_FAILED':result.stderr??''})
    if(result.status!==0)return {ok:false,teamId,applied:apply,steps:results}
  }
  for(const [kind,script] of [['requirements-out','sync-requirements-to-gitea.mjs'],['bugs-out','sync-bugs-to-gitea.mjs']]){
    if(!outbound||!env.GITEA_WRITE_TOKEN){
      results.push({kind,status:'skipped',reason:!outbound?'OUTBOUND_NOT_REQUESTED':'GITEA_WRITE_TOKEN_NOT_CONFIGURED'})
      continue
    }
    const result=invoke(script,[...base,...(url?['--url',url]:[]),...(apply?['--apply']:[])])
    let counts
    try{counts=JSON.parse(result.stdout).counts}catch{/* preserve complete script output */}
    results.push({kind,status:result.status!==0?'failed':counts?.conflicts?'needs_attention':'success',exitCode:result.status??1,counts,output:result.stdout??'',error:result.error?'CHILD_EXECUTION_FAILED':result.stderr??''})
    if(result.status!==0)return {ok:false,teamId,applied:apply,steps:results}
  }
  const settled=invoke('business-worker.mjs',businessArgs)
  let settledReport
  try{settledReport=JSON.parse(settled.stdout)}catch{/* preserve full output */}
  results.push({kind:'business-after-sync',status:settled.status===0?'success':'failed',exitCode:settled.status??1,notifications:settledReport?.notifications??[],output:settled.stdout??'',error:settled.stderr??''})
  if(settled.status!==0)return {ok:false,teamId,applied:apply,steps:results}
  const notifications=[...new Map(results.flatMap(step=>step.notifications??[]).map(n=>[n.id??`${n.itemId}:${n.reason}:${n.subjectVersion}`,n])).values()]
  return {ok:!results.some(step=>step.status==='needs_attention'),teamId,applied:apply,steps:results,notifications}
}

if(isMain(import.meta.url)){
  try{const result=runTeamSync();console.log(JSON.stringify(result,null,2));if(!result.ok)process.exitCode=1}
  catch{console.error(JSON.stringify({ok:false,error:'SYNC_RUN_FAILED'}));process.exitCode=1}
}
