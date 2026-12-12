import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {fail} from './gitea-sync-common.mjs'
import {assertCredentialOrigin} from './credential-origin.mjs'
import {platformCredential,resolveDeviceCredential} from '../../integrations/localapp/device-auth-client.mjs'
import {resolveNativeTaskClient} from './native-task-client.mjs'

export function createSddUserClient(server,{key=process.env.QEDAWORK_API_KEY,fetchImpl=fetch}={}){
 const base=new URL(server)
 if(base.origin!==server||base.username||base.password||base.protocol!=='https:'&&!(base.protocol==='http:'&&['localhost','127.0.0.1'].includes(base.hostname)))fail('INVALID_SDD_SERVER')
 assertCredentialOrigin(server,'QEDASDD_ALLOWED_ORIGINS')
 let identity
 const onIdentity=value=>{const next=JSON.stringify(value);if(identity!==undefined&&identity!==next)fail('LOCALAPP_IDENTITY_CHANGED');identity=next}
 return async(path,body)=>{
  const issuer=process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com'
  let credential=await platformCredential(issuer,{key,fetchImpl,onIdentity})
  if(!credential)fail('LOCALAPP_LOGIN_REQUIRED')
  const target=new URL(path,base)
  if(target.origin!==base.origin||!target.pathname.startsWith('/qedasdd/'))fail('INVALID_SDD_USER_PATH')
  const perform=()=>fetchImpl(target,{method:body===undefined?'GET':'POST',redirect:'error',headers:{'X-API-Key':credential,...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(150000)})
  let response=await perform()
  if(response.status===401&&!key&&!process.env.QEDAWORK_API_KEY&&credential.startsWith('la_access_')){await resolveDeviceCredential(issuer,{fetchImpl,forceRefresh:true});credential=await platformCredential(issuer,{key,fetchImpl,onIdentity});response=await perform()}
  const data=await response.json().catch(()=>null)
  if(!response.ok){const code=typeof data?.error==='string'&&/^[A-Z][A-Z0-9_]{1,79}$/.test(data.error)?data.error:'SDD_USER_HTTP_'+response.status;fail(code)}
  return data
 }
}

const execute=promisify(execFile)
export async function callNativeTask(server,taskId,args,{home=process.env.QEDA_TASK_CONFIG_HOME,client=process.env.QEDASDD_TASK_CLIENT}={}){
 if(!/^[A-Za-z0-9-]{1,80}$/.test(taskId??''))fail('INVALID_SDD_TASK_ID')
 client=await resolveNativeTaskClient(server,{home,client})
 let result
 try{result=await execute(process.env.QEDASDD_PYTHON??'python',[client,'--server',server,'--task',taskId,...args],{encoding:'utf8',windowsHide:true,timeout:150000,maxBuffer:8*1024*1024,env:{...process.env,...(home?{QEDA_TASK_CONFIG_HOME:home}:{}),PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}})}catch(error){if(error.code===2){try{return {...JSON.parse(error.stdout),clientExitCode:2}}catch{/* Only structured native incomplete/check results are returned. */}}fail(error.code==='ENOENT'?'QEDASDD_PYTHON_NOT_FOUND':'SDD_CLIENT_OPERATION_FAILED')}
 try{return JSON.parse(result.stdout)}catch{fail('INVALID_SDD_TASK_RESPONSE')}
}

/** Connect without printing the one-use code. Review tasks get their own
 * credential directory, containing only the read-only reviewer capability. */
export async function connectSddGrant(server,grant,{review=false,call=callNativeTask}={}){
 const match=String(grant?.prompt??'').match(/--server '([^']+)' --task '([^']+)' connect --code '([^']+)'/)
 if(!match||match[1]!==server||grant.id&&grant.id!==match[2])fail('INVALID_SDD_GRANT_PROMPT')
 const taskId=match[2],base=process.env.QEDA_TASK_CONFIG_HOME??join(homedir(),'.config','qedasdd')
 const home=review?join(base,'independent-reviews',taskId):base
 mkdirSync(home,{recursive:true,mode:0o700})
 await call(server,taskId,['connect','--code',match[3]],{home})
 const task=await call(server,taskId,['task'],{home})
 // Reviewer contexts omit taskId; the native endpoint still enforces that the
 // requested ID is bound to this authenticated reviewer credential.
 if(task.taskId!==taskId&&!(review&&task.taskId===undefined&&Array.isArray(task.targets)&&typeof task.role==='string'))fail('SDD_TASK_IDENTITY_MISMATCH')
 return {server,taskId,role:task.role,credentialsHome:home,task}
}

export async function userSddView(server,changeId,deps={}){
 if(!/^[A-Za-z0-9-]{1,100}$/.test(changeId??''))fail('INVALID_SDD_CHANGE_ID')
 return (deps.userClient??createSddUserClient(server,deps))('/qedasdd/devops-change?change='+encodeURIComponent(changeId))
}
