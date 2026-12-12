#!/usr/bin/env node
import {setTimeout as pause} from 'node:timers/promises'
import {createPlatformApi} from './lib/gitea-sync-io.mjs'
import {options,teamNumber,isMain,sanitizedError} from './lib/gitea-sync-common.mjs'
import {advanceBusiness} from './lib/business-automation.mjs'
import {runTeamSync} from './run-team-sync.mjs'
import {syncManagedFacts} from './sync-managed-facts.mjs'

export async function main(args=process.argv.slice(2),deps={}){
 const opts=options(args),teamId=teamNumber(opts.value('team-id')),apply=opts.flag('apply'),watch=opts.flag('watch')
 const api=deps.api??createPlatformApi({server:process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com',key:process.env.QEDAWORK_API_KEY??''})
 const advance=deps.advance??advanceBusiness
 if(!watch)return advance(api,teamId,{apply,executeActions:!opts.flag('no-actions')})
 if(!apply)throw new Error('WATCH_REQUIRES_APPLY')
 const interval=Number(opts.value('interval-ms',5000)),syncInterval=Number(opts.value('sync-interval-seconds',300))*1000
 const duration=opts.value('duration-seconds',undefined)===undefined?Infinity:Number(opts.value('duration-seconds'))*1000,started=Date.now()
 if(!Number.isFinite(interval)||interval<1000||!Number.isFinite(syncInterval)||syncInterval<30000||!(duration>0))throw new Error('INVALID_WORKER_INTERVAL')
 let stopped=false,lastSync=0,lastError='',lastSyncError=''
 const stop=()=>{stopped=true}
 process.once('SIGINT',stop);process.once('SIGTERM',stop)
 try{
  while(!stopped&&Date.now()-started<duration){
   try{
    if(opts.flag('sync')&&Date.now()-lastSync>=syncInterval){
     try{
      const syncArgs=args.filter(x=>x!=='--watch')
      const synced=await (deps.sync??(opts.flag('managed-only')?()=>syncManagedFacts(api,teamId,{apply:true}):runTeamSync))(syncArgs)
      if(!synced.ok&&lastSyncError!=='SYNC_REQUIRES_ATTENTION'){(deps.log??console.log)(JSON.stringify({type:'exception',reason:'SYNC_REQUIRES_ATTENTION',steps:synced.steps}));lastSyncError='SYNC_REQUIRES_ATTENTION'}
      if(synced.ok)lastSyncError=''
      for(const notice of synced.notifications??[])(deps.log??console.log)(JSON.stringify({type:'notification',...notice}))
     }catch(error){deps.onError?.(error);const code=sanitizedError(error);if(code!==lastSyncError)(deps.log??console.log)(JSON.stringify({type:'exception',reason:code,source:'sync'}));lastSyncError=code}
     finally{lastSync=Date.now()}
    }
    const result=await advance(api,teamId,{apply:true})
    for(const notice of result.notifications??[])(deps.log??console.log)(JSON.stringify({type:'notification',...notice}))
    lastError=''
   }catch(error){deps.onError?.(error);const code=sanitizedError(error);if(code!==lastError)(deps.log??console.log)(JSON.stringify({type:'exception',reason:code}));lastError=code}
   if(!stopped)await pause(interval)
  }
 }finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop)}
 return {ok:true,stopped:true}
}
if(isMain(import.meta.url))main().then(result=>console.log(JSON.stringify(result,null,2))).catch(error=>{console.error(JSON.stringify({ok:false,error:sanitizedError(error)}));process.exitCode=1})
