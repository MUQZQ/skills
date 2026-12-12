import {mkdir,readFile,writeFile,rename,lstat} from 'node:fs/promises'
import {join} from 'node:path'
import {homedir} from 'node:os'
import {createHash,randomUUID} from 'node:crypto'

const hash=value=>createHash('sha256').update(value).digest('hex')
export async function resolveNativeTaskClient(server,{home=process.env.QEDA_TASK_CONFIG_HOME,client=process.env.QEDASDD_TASK_CLIENT,fetchImpl=fetch}={}){
 if(client)return client
 const origin=new URL(server)
 if(origin.origin!==server||origin.username||origin.password||origin.protocol!=='https:'&&!(origin.protocol==='http:'&&['localhost','127.0.0.1'].includes(origin.hostname)))throw Error('INVALID_SDD_SERVER')
 const directory=join(home??join(homedir(),'.config','qedasdd'),'client-cache')
 await mkdir(directory,{recursive:true,mode:0o700})
 if((await lstat(directory)).isSymbolicLink())throw Error('SDD_CLIENT_CACHE_SYMLINK')
 const path=join(directory,'qeda_task-'+hash(server).slice(0,16)+'.py')
 try{
  if((await lstat(path)).isSymbolicLink())throw Error('SDD_CLIENT_CACHE_SYMLINK')
  const [body,checksum]=await Promise.all([readFile(path),readFile(path+'.sha256','utf8')])
  if(hash(body)===checksum.trim())return path
 }catch(error){if(error.message==='SDD_CLIENT_CACHE_SYMLINK')throw error;if(error.code!=='ENOENT')throw error}
 const response=await fetchImpl(server+'/qedasdd/qeda_task.py',{redirect:'error',signal:AbortSignal.timeout(20000)})
 if(!response.ok)throw Error('SDD_NATIVE_CLIENT_DOWNLOAD_FAILED')
 const body=await response.text()
 if(Buffer.byteLength(body)>1000000||!body.includes('argparse')||/<(?:!doctype|html)/i.test(body))throw Error('INVALID_SDD_NATIVE_CLIENT')
 const temporary=path+'.'+randomUUID()+'.tmp'
 await writeFile(temporary,body,{mode:0o600,flag:'wx'});await rename(temporary,path)
 await writeFile(path+'.sha256',hash(body)+'\n',{mode:0o600})
 return path
}
