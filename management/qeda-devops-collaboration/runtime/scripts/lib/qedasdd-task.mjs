import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fail} from './gitea-sync-common.mjs'
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

export function hasLocalSddGrant(server,taskId){
 if(!/^[A-Za-z0-9-]{1,80}$/.test(taskId??''))return false
 const base=process.env.QEDA_TASK_CONFIG_HOME??join(homedir(),'.config','qedasdd')
 const key=createHash('sha256').update(server.replace(/\/+$/,'')).digest('hex').slice(0,16)
 return existsSync(join(base,key,'tasks',taskId+'.json'))
}

/** Reuse the installed QEDASDD task client and its own scoped credential store. */
const execute=promisify(execFile)
export async function readSddTask(server,taskId) {
  const client=process.env.QEDASDD_TASK_CLIENT
  if(!client)fail('MISSING_QEDASDD_TASK_CLIENT')
  let result
  try{result=await execute(process.env.QEDASDD_PYTHON??'python',[client,'--server',server,'--task',taskId,'task'],{encoding:'utf8',timeout:150000,maxBuffer:4*1024*1024,env:{...process.env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}})}catch{fail('SDD_TASK_READ_FAILED')}
  try{return JSON.parse(result.stdout)}catch{fail('INVALID_SDD_TASK_RESPONSE')}
}
