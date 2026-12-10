#!/usr/bin/env node
import {createPlatformApi} from './lib/gitea-sync-io.mjs'
import {isMain,options,teamNumber,fail,sanitizedError} from './lib/gitea-sync-common.mjs'
import {readTeamRow} from './team-reader.mjs'
import {persistTeamData} from './team-writer.mjs'
import {readSddTask,hasLocalSddGrant} from './lib/qedasdd-task.mjs'
import {sddFact,replaceBusinessItem} from './lib/devops-collaboration.mjs'
import {recordSddError} from './lib/sdd-sync-health.mjs'
import {writeSddFact,sameSddFacts} from './lib/sdd-fact-writer.mjs'
import {assertSddSource} from './lib/sdd-source-policy.mjs'
import {setTimeout as pause} from 'node:timers/promises'
import {localSddConnection} from './lib/sdd-connection.mjs'
import {qualifiedSddFact} from './lib/sdd-business-reference.mjs'
import {refreshUserSdd} from './lib/sdd-registration.mjs'

export async function main(args=process.argv.slice(2),deps={}) {
  const opts=options(args),teamId=teamNumber(opts.value('team-id'))
  if(!deps.readSdd&&!process.env.QEDASDD_TASK_CLIENT&&!opts.flag('user-api')&&!process.env.QEDAWORK_API_KEY)return {ok:true,status:'skipped',reason:'QEDASDD_TASK_CLIENT_NOT_CONFIGURED',teamId}
  const api=deps.api??createPlatformApi({server:process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com',key:process.env.QEDAWORK_API_KEY??''})
  const row=await (deps.loadTeam??readTeamRow)(api,teamId)
  let data=JSON.parse(row.data)
  const selected=opts.value('business-id',undefined)
  const items=[...data.tasks,...(data.bugs??[])].filter(item=>item.sdd&&(!item.sdd.completed||item.sdd.sourceKind==='project'&&(selected||item.workflowPhase!=='completed'))&&(!selected||item.id===selected||item.requirementKey===selected||item.bugKey===selected))
  if(!items.length)return {ok:true,status:'skipped',reason:'NO_SDD_BINDINGS',teamId}
  // Refuse a silently truncated batch. The runner timeout also bounds external task requests.
  if(items.length>25)fail('SDD_BATCH_TOO_LARGE')
  const updates=[];let noGrant=0
  for(const item of items){
    if(opts.flag('user-api')||item.sdd.observationMode==='user-api'){
      try{
        const result=await refreshUserSdd(api,teamId,item.id,{apply:opts.flag('apply'),userClient:deps.userClient,loadTeam:deps.loadTeam??readTeamRow})
        if(result.changed)updates.push({item,next:result.sdd,persisted:true})
      }catch(error){if(opts.flag('apply'))await recordSddError(api,teamId,item.id,{...item.sdd,projectionRevision:item.sdd.projectionRevision??0},error,{loadTeam:deps.loadTeam??readTeamRow});throw error}
      continue
    }
    if(!deps.readSdd&&!process.env.QEDASDD_TASK_CLIENT){noGrant++;continue}
    const connection=(deps.loadConnection??localSddConnection)(teamId,item.id)??item.sdd
    if(!deps.readSdd&&!hasLocalSddGrant(connection.server,connection.taskId)){noGrant++;continue}
    try{
      await assertSddSource(api,teamId,connection.server)
      const fact=await (deps.readSdd??readSddTask)(connection.server,connection.taskId)
      const next=await qualifiedSddFact(api,teamId,item,data,connection.server,connection.taskId,fact)
      if(!sameSddFacts(item.sdd,next)){data=replaceBusinessItem(data,item,{...item,sdd:next});updates.push({item,next})}
    }catch(error){
      if(opts.flag('apply'))await recordSddError(api,teamId,item.id,{...connection,projectionRevision:item.sdd.projectionRevision??0},error,{loadTeam:deps.loadTeam??readTeamRow,persist:deps.persist})
      throw error
    }
  }
  let conflicts=0
  if(opts.flag('apply'))for(const {item,next,persisted} of updates){
    if(persisted)continue
    try{await writeSddFact(api,teamId,item.id,next,{persist:deps.persist,row,data,expectedProjectionRevision:item.sdd.projectionRevision??0})}
    catch(error){if(error.code==='SDD_FACT_CONFLICT'){conflicts++;continue}throw error}
  }
  if(noGrant===items.length)return {ok:true,status:'skipped',reason:'NO_LOCAL_SDD_GRANT',teamId}
  return {ok:true,teamId,applied:opts.flag('apply'),pending:conflicts>0,counts:{updated:updates.length-conflicts,skipped:noGrant,conflicts}}
}
if(isMain(import.meta.url)){
 const args=process.argv.slice(2),opts=options(args)
 const run=async()=>{
  if(!opts.flag('watch'))return main(args)
  const duration=Number(opts.value('duration-seconds',900)),interval=Number(opts.value('interval-seconds',15))
  if(!Number.isFinite(duration)||duration<=0||duration>900||!Number.isFinite(interval)||interval<5)fail('INVALID_SDD_WATCH_INTERVAL')
  const until=Date.now()+duration*1000;let lastError=''
  while(Date.now()<until){
    try{const result=await main(args);if(result.counts?.updated)console.log(JSON.stringify(result));lastError=''}
    catch(error){const code=sanitizedError(error);if(code!==lastError)console.log(JSON.stringify({ok:false,error:code}));lastError=code}
    if(Date.now()<until)await pause(Math.min(interval*1000,until-Date.now()))
  }
  return {ok:true,stopped:true}
 }
 run().then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(JSON.stringify({ok:false,error:sanitizedError(error)}));process.exitCode=1})
}
