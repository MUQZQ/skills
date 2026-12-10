#!/usr/bin/env node
import {readFileSync} from 'node:fs'
import {setTimeout as pause} from 'node:timers/promises'
import {createPlatformApi,createGiteaSource} from './lib/gitea-sync-io.mjs'
import {createGiteaWriter} from './lib/gitea-write-io.mjs'
import {parseRepository,options,isMain,fail,sanitizedError} from './lib/gitea-sync-common.mjs'
import {scanPrWorkItems} from './lib/pr-work-item-check.mjs'
import {PR_WORK_ITEM_CONTEXT} from './lib/pr-work-item-gate.mjs'
import {withPrStatusLock} from './lib/pr-status-lock.mjs'

export function validatePrGateConfig(config){
 if(!config||config.version!==1||!Array.isArray(config.teamIds)||!config.teamIds.length||config.teamIds.some(n=>!Number.isSafeInteger(n)||n<1)||new Set(config.teamIds).size!==config.teamIds.length||!Array.isArray(config.branches)||!config.branches.length||config.branches.some(b=>typeof b!=='string'||!b||b.includes('[')))fail('INVALID_PR_GATE_CONFIG')
 if(config.actorBindings!==undefined&&(!config.actorBindings||typeof config.actorBindings!=='object'||Array.isArray(config.actorBindings)||Object.entries(config.actorBindings).some(([k,v])=>!k||typeof v!=='string'||!v)))fail('INVALID_PR_GATE_ACTOR_BINDINGS')
 return {...config,repository:parseRepository(config.repositoryUrl)}
}
/** Optional delegated team credentials are selected explicitly, never on 403. */
export function createPrGateApi({env=process.env,fetchImpl}={}){
 const server=env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com',base=createPlatformApi({server,key:env.QEDAWORK_API_KEY??'',fetchImpl}),clients=new Map()
 if(env.QEDA_PR_TEAM_KEYS_FILE){const keys=JSON.parse(readFileSync(env.QEDA_PR_TEAM_KEYS_FILE,'utf8'));if(!keys||typeof keys!=='object'||Array.isArray(keys))fail('INVALID_PR_TEAM_KEYS');for(const [id,key]of Object.entries(keys)){if(!/^[1-9][0-9]*$/.test(id)||typeof key!=='string'||!key)fail('INVALID_PR_TEAM_KEYS');clients.set(Number(id),createPlatformApi({server,key,fetchImpl}))}}
 const api=(kind,name,p)=>{if(kind!=='queries'&&!['sync_locks.acquire','sync_locks.release'].includes(name))fail('PR_GATE_API_WRITE_FORBIDDEN');const id=p.teamId??p.id,client=clients.get(Number(id));if(client&&kind!=='queries')fail('PR_DELEGATED_KEY_READ_ONLY');return (client??base)(kind,name,p)}
 if(env.QEDA_PR_GATE_SECRET_FILE){const proof=readFileSync(env.QEDA_PR_GATE_SECRET_FILE,'utf8').trim();if(proof.length<32)fail('INVALID_PR_GATE_PROOF');const privateApi=createPlatformApi({server,key:env.QEDAWORK_API_KEY??'',fetchImpl,prGateKey:proof});api.prGateTeam=async(teamId,repository)=>{if(!repository)fail('PR_GATE_REPOSITORY_SCOPE_REQUIRED');return (await privateApi('queries','workflow.prGateTeam',{teamId,repositoryUrl:typeof repository==='string'?repository:repository.instanceUrl+'/'+repository.repository})).row?.snapshot}}
 return api
}
export async function runPrGate(api,config,{apply=false,source,writer,withLock=withPrStatusLock,loadTeam,memo}={}){
 const c=validatePrGateConfig(config)
 const statusToken=process.env.GITEA_PR_CHECK_TOKEN_FILE?readFileSync(process.env.GITEA_PR_CHECK_TOKEN_FILE,'utf8').trim():process.env.GITEA_PR_CHECK_TOKEN??''
 source??=createGiteaSource(c.repository,{token:process.env.GITEA_TOKEN??statusToken})
 writer??=createGiteaWriter(c.repository,{token:statusToken,readToken:process.env.GITEA_TOKEN??''})
 const run=async()=>{
  const rules=await writer.branchProtections()
  const protectedBranches=c.branches.map(branch=>({branch,rule:rules.find(r=>(r.rule_name??r.branch_name)===branch)}))
  const protectionReady=protectedBranches.every(p=>p.rule?.enable_status_check&&p.rule.status_check_contexts?.includes(PR_WORK_ITEM_CONTEXT)&&p.rule.block_admin_merge_override&&!p.rule.enable_bypass_allowlist)
  if(apply&&!protectionReady)fail('PR_REQUIRED_BRANCH_CHECK_NOT_ENABLED')
  const report=await scanPrWorkItems(api,{source,writer,teamIds:c.teamIds,actorBindings:c.actorBindings,branches:c.branches,apply,loadTeam,memo})
  return {...report,protectionReady}
 }
 // Status checks never create Issues. Serialize checker instances separately so
 // a full scan cannot occupy the Issue-creation mutex used by existing syncs.
 const statusLock={...c.repository,repository:c.repository.repository+'#'+PR_WORK_ITEM_CONTEXT}
 return apply?withLock(api,statusLock,c.teamIds[0],run):run()
}
export async function main(args=process.argv.slice(2),deps={}){
 const opts=options(args),path=opts.value('config',process.env.QEDA_PR_GATE_CONFIG),apply=opts.flag('apply'),watch=opts.flag('watch')
 if(!path)fail('PR_GATE_CONFIG_REQUIRED')
 const api=deps.api??createPrGateApi()
 const interval=Number(opts.value('interval-ms',15000));if(!Number.isFinite(interval)||interval<5000||interval>60000)fail('INVALID_PR_GATE_INTERVAL')
 if(watch&&!apply)fail('WATCH_REQUIRES_APPLY')
 const memo=new Map();let stopped=false,last='',failed=false;const stop=()=>{stopped=true};process.once('SIGINT',stop);process.once('SIGTERM',stop)
 try{do{
  try{const report=await runPrGate(api,JSON.parse(readFileSync(path,'utf8')),{apply,...deps,memo});failed=!report.ok;const text=JSON.stringify(report);if(text!==last)(deps.log??console.log)(text);last=text;if(!watch)return report}
  catch(error){failed=true;const text=JSON.stringify({ok:false,error:sanitizedError(error)});if(text!==last)(deps.log??console.log)(text);last=text;if(!watch)throw error}
  if(!stopped)await pause(interval)
 }while(!stopped)}finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop)}
 return {ok:!failed,stopped:true}
}
if(isMain(import.meta.url))main().then(r=>{if(!r.ok)process.exitCode=1}).catch(()=>{process.exitCode=1})
