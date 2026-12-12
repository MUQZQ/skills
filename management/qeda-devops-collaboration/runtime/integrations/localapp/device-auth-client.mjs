import {randomBytes,createHash,randomUUID} from 'node:crypto'
import {spawn} from 'node:child_process'
import {homedir,hostname} from 'node:os'
import {join,resolve,dirname} from 'node:path'
import {readFile,mkdir,writeFile,rename,lstat,rm,open} from 'node:fs/promises'
import {setTimeout as pause} from 'node:timers/promises'

export const deviceClientId='qeda-devops-collaboration'
const inflight=new Map(),memory=new Map()
const fail=(code)=>{throw Object.assign(Error(code),{code})}
export function authOrigin(server){const u=new URL(server);if(u.origin!==server||u.username||u.password||u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)))fail('INVALID_LOCALAPP_AUTH_ORIGIN');return u.origin}
const configRoot=()=>resolve(process.env.LOCALAPP_AUTH_HOME??join(homedir(),'.localapp','device-auth'))
const cacheFile=server=>join(configRoot(),createHash('sha256').update(authOrigin(server)).digest('hex')+'.json')
async function noSymlink(path){try{if((await lstat(path)).isSymbolicLink())fail('UNSAFE_AUTH_CACHE_PATH')}catch(e){if(e.code!=='ENOENT')throw e}}
async function protect(text,decrypt=false){
 if(process.platform!=='win32')return text
 const script=`Add-Type -AssemblyName System.Security; [Console]::InputEncoding=[Text.UTF8Encoding]::new($false); [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $v=[Console]::In.ReadToEnd(); $e=[Text.Encoding]::UTF8.GetBytes('LocalApp device authorization v1'); ${decrypt?"$b=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Text.Encoding]::UTF8.GetString($b))":"$b=[Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($b))"}`
 return new Promise((yes,no)=>{const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,stdio:['pipe','pipe','pipe']});let out='';child.stdout.setEncoding('utf8');child.stdout.on('data',s=>{out+=s});child.stderr.resume();child.on('error',()=>no(Object.assign(Error('OS_CREDENTIAL_PROTECTION_UNAVAILABLE'),{code:'OS_CREDENTIAL_PROTECTION_UNAVAILABLE'})));child.on('close',code=>code===0?yes(out):no(Object.assign(Error('OS_CREDENTIAL_PROTECTION_FAILED'),{code:'OS_CREDENTIAL_PROTECTION_FAILED'})));child.stdin.end(text)})
}
async function load(server){
 const path=cacheFile(server);await noSymlink(dirname(path));await noSymlink(path)
 let file,stamp;try{const meta=await lstat(path);stamp=meta.ino+':'+meta.mtimeMs+':'+meta.size;if(memory.get(server)?.stamp===stamp)return memory.get(server).value;file=JSON.parse(await readFile(path,'utf8'))}catch(e){if(e.code==='ENOENT'){memory.delete(server);return null};fail('INVALID_LOCALAPP_AUTH_CACHE')}
 const text=file.protection==='windows-dpapi'?await protect(file.data,true):file.protection==='file-permissions'&&process.platform!=='win32'?file.data:null
 if(text===null)fail('AUTH_CACHE_PROTECTION_MISMATCH')
 let value;try{value=JSON.parse(text)}catch{fail('INVALID_LOCALAPP_AUTH_CACHE')}
 if(value.issuer!==server||value.client_id!==deviceClientId||typeof value.user?.id!=='string'||!/^la_access_[-_A-Za-z0-9]{43}$/.test(value.access_token??'')||!/^la_refresh_[-_A-Za-z0-9]{43}$/.test(value.refresh_token??'')||!Number.isFinite(value.expires_at))fail('INVALID_LOCALAPP_AUTH_CACHE')
 memory.set(server,{stamp,value});return value
}
async function save(server,value){
 const path=cacheFile(server);await noSymlink(dirname(path));await mkdir(dirname(path),{recursive:true,mode:0o700});await noSymlink(path)
 const tmp=path+'.'+randomUUID()+'.tmp',text=JSON.stringify(value),data=JSON.stringify({version:1,protection:process.platform==='win32'?'windows-dpapi':'file-permissions',data:await protect(text)})
 try{const f=await open(tmp,'wx',0o600);try{await f.writeFile(data);await f.sync()}finally{await f.close()};await rename(tmp,path);memory.delete(server)}finally{await rm(tmp,{force:true})}
}
async function locked(server,fn){
 const lock=cacheFile(server)+'.lock';await mkdir(dirname(lock),{recursive:true,mode:0o700});await noSymlink(dirname(lock))
 for(let n=0;n<120;n++){
  try{await mkdir(lock,{mode:0o700});await writeFile(join(lock,'owner.json'),JSON.stringify({pid:process.pid,at:Date.now()}),{mode:0o600});try{return await fn()}finally{await rm(lock,{recursive:true,force:true})}}
  catch(e){if(e.code!=='EEXIST')throw e;await noSymlink(lock);try{const owner=JSON.parse(await readFile(join(lock,'owner.json'),'utf8'));if(Number.isSafeInteger(owner.pid)&&Date.now()-owner.at>2000){try{process.kill(owner.pid,0)}catch(err){if(err.code==='ESRCH'){await rm(lock,{recursive:true,force:true});continue}}}}catch{/* A new lock may not have written its owner metadata yet. */};await pause(250)}
 }
 fail('LOCALAPP_AUTH_CACHE_BUSY')
}
async function request(server,path,body,{fetchImpl=fetch}={}){
 const r=await fetchImpl(authOrigin(server)+path,{method:body===undefined?'GET':'POST',redirect:'error',headers:body===undefined?{}:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)})
 const data=await r.json().catch(()=>null)
 if(!r.ok){const allowed=new Set(['authorization_pending','slow_down','access_denied','expired_token','invalid_grant','invalid_client']);const code=allowed.has(data?.error)?data.error:'LOCALAPP_AUTH_HTTP_'+r.status;throw Object.assign(Error(code),{code,status:r.status})}
 return data
}
async function verify(server,value,{expectedAccount,fetchImpl=fetch}={}){
 if(value.issuer!==server||value.client_id!==deviceClientId||value.scope!=='qedadevops qedasdd'||!/^la_access_[-_A-Za-z0-9]{43}$/.test(value.access_token??'')||!/^la_refresh_[-_A-Za-z0-9]{43}$/.test(value.refresh_token??'')||!Number.isFinite(value.expires_at))fail('INVALID_LOCALAPP_DEVICE_RESPONSE')
 const r=await fetchImpl(server+'/api/me',{headers:{'X-API-Key':value.access_token},redirect:'error',signal:AbortSignal.timeout(15000)}),body=await r.json()
 if(!r.ok||body.success!==true||body.data?.id!==value.user?.id||expectedAccount&&body.data.id!==expectedAccount||body.data.authorization?.kind!=='localapp-device'||body.data.authorization?.grantId!==value.grant_id)fail('LOCALAPP_DEVICE_IDENTITY_MISMATCH')
 return value
}
export async function openAuthorizationBrowser(url){
 const u=new URL(url);if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname)))fail('INVALID_AUTHORIZATION_URL')
 const bin=process.platform==='win32'?'rundll32.exe':process.platform==='darwin'?'open':'xdg-open',args=process.platform==='win32'?['url.dll,FileProtocolHandler',url]:[url]
 await new Promise((yes,no)=>{const child=spawn(bin,args,{windowsHide:true,stdio:'ignore',detached:true});child.once('spawn',()=>{child.unref();yes()});child.once('error',()=>no(Object.assign(Error('AUTH_BROWSER_OPEN_FAILED'),{code:'AUTH_BROWSER_OPEN_FAILED'})))})
}
export async function loginDevice(server,{fetchImpl=fetch,openBrowser=openAuthorizationBrowser,onProgress=()=>{},expectedAccount,deviceName='Agent · '+hostname(),clock=Date.now,sleep=pause}={}){
 authOrigin(server)
 const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url')
 const pending=await request(server,'/api/auth/device/start',{client_id:deviceClientId,device_name:deviceName,code_challenge:challenge,code_challenge_method:'S256'},{fetchImpl})
 const verifyUrl=new URL(pending.verification_uri_complete)
 if(pending.issuer!==server||pending.client_id!==deviceClientId||verifyUrl.origin!==server||verifyUrl.pathname!=='/auth/device'||verifyUrl.searchParams.get('user_code')!==pending.user_code||!/^ldc_[-_A-Za-z0-9]{43}$/.test(pending.device_code??'')||!Number.isFinite(pending.expires_in)||pending.expires_in<1||pending.expires_in>900)fail('INVALID_LOCALAPP_DEVICE_START')
 const end=clock()+pending.expires_in*1000;let interval=Math.max(3,Number(pending.interval)||3)*1000
 await onProgress({type:'localapp_login_required',verificationUrl:verifyUrl.href,userCode:pending.user_code,expiresAt:end,message:'请在 LocalApp 登录确认；完成后当前 Agent 将自动继续。'})
 if(openBrowser)await openBrowser(verifyUrl.href)
 while(clock()<end){
  try{
   const value=await request(server,'/api/auth/device/token',{client_id:deviceClientId,grant_type:'urn:ietf:params:oauth:grant-type:device_code',device_code:pending.device_code,code_verifier:verifier},{fetchImpl})
   try{await verify(server,value,{expectedAccount,fetchImpl});await locked(server,()=>save(server,value))}
   catch(e){await request(server,'/api/auth/device/revoke',{client_id:deviceClientId,refresh_token:value.refresh_token},{fetchImpl}).catch(()=>{});throw e}
   return {ok:true,account:value.user.id,server,grantId:value.grant_id,expiresAt:value.expires_at,mode:'browser',stored:true}
  }catch(e){if(e.code==='slow_down')interval+=5000;else if(e.code!=='authorization_pending')throw e}
  await sleep(Math.min(interval,Math.max(1,end-clock())))
 }
 fail('LOCALAPP_LOGIN_EXPIRED')
}
export async function resolveDeviceCredential(server,{fetchImpl=fetch,clock=Date.now,forceRefresh=false}={}){
 authOrigin(server)
 if(inflight.has(server))return inflight.get(server)
 const job=(async()=>{
  const initial=await load(server);if(!initial)return null
  if(!forceRefresh&&initial.expires_at>clock()+60000)return initial.access_token
  return locked(server,async()=>{
   const value=await load(server);if(!value)return null
   if(!forceRefresh&&value.expires_at>clock()+60000)return value.access_token
   if(!value.pendingRefreshId){value.pendingRefreshId=randomBytes(24).toString('base64url');await save(server,value)}
   try{
    const next=await request(server,'/api/auth/device/token',{client_id:deviceClientId,grant_type:'refresh_token',refresh_token:value.refresh_token,request_id:value.pendingRefreshId},{fetchImpl})
    if(next.grant_id!==value.grant_id)fail('LOCALAPP_DEVICE_IDENTITY_MISMATCH')
    await verify(server,next,{expectedAccount:value.user.id,fetchImpl});await save(server,next);return next.access_token
   }catch(e){if(['invalid_grant','access_denied','LOCALAPP_DEVICE_IDENTITY_MISMATCH'].includes(e.code)){await rm(cacheFile(server),{force:true});fail('LOCALAPP_LOGIN_REQUIRED')};throw e}
  })
 })()
 inflight.set(server,job);try{return await job}finally{inflight.delete(server)}
}
export async function deviceLoginStatus(server,{validate=false,fetchImpl=fetch}={}){const v=await load(authOrigin(server));if(!v)return {loggedIn:false,server};let valid=true;if(validate){try{const key=await resolveDeviceCredential(server,{fetchImpl}),r=await fetchImpl(server+'/api/me',{headers:{'X-API-Key':key},redirect:'error',signal:AbortSignal.timeout(15000)}),body=await r.json();valid=r.ok&&body.success===true&&body.data?.id===v.user.id&&body.data.authorization?.grantId===v.grant_id}catch{valid=false}}return {loggedIn:valid,stored:true,account:v.user.id,server,grantId:v.grant_id,expiresAt:v.expires_at,refreshExpiresAt:v.refresh_expires_at}}
export async function logoutDevice(server,{fetchImpl=fetch}={}){authOrigin(server);return locked(server,async()=>{const v=await load(server);if(v)await request(server,'/api/auth/device/revoke',{client_id:deviceClientId,refresh_token:v.refresh_token},{fetchImpl});await rm(cacheFile(server),{force:true});return {ok:true,loggedOut:true,server}})}
/** Explicit old API keys retain precedence and never fall back to another user. */
export async function platformCredential(server,{key,fetchImpl,onIdentity=()=>{}}={}){
 const explicit=key||process.env.QEDAWORK_API_KEY
 if(explicit){onIdentity({mode:'api-key',credentialId:createHash('sha256').update(explicit).digest('hex')});return explicit}
 authOrigin(server);const before=await load(server),token=await resolveDeviceCredential(server,{fetchImpl}),after=await load(server)
 if(before&&after&&(before.user.id!==after.user.id||before.grant_id!==after.grant_id))fail('LOCALAPP_IDENTITY_CHANGED')
 onIdentity(after?{mode:'device',account:after.user.id,grantId:after.grant_id}:{mode:'none'})
 return token
}
