import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFileSync,existsSync,readdirSync,realpathSync} from 'node:fs'
import {resolve,join,dirname,relative,isAbsolute} from 'node:path'
import {fail} from './gitea-sync-common.mjs'
const execute=promisify(execFile)
function openspecCommand(args,cwd){
 if(process.env.OPENSPEC_NODE_CLI)return [process.execPath,[process.env.OPENSPEC_NODE_CLI,...args]]
 if(process.env.QEDA_OPENSPEC_BIN)return [process.env.QEDA_OPENSPEC_BIN,args]
 for(let dir=cwd;dir;dir=dirname(dir)===dir?null:dirname(dir)){
  const pkg=join(dir,'node_modules','@fission-ai','openspec','package.json')
  if(existsSync(pkg)){const p=JSON.parse(readFileSync(pkg,'utf8'));return [process.execPath,[resolve(dirname(pkg),typeof p.bin==='string'?p.bin:p.bin.openspec),...args]]}
 }
 if(process.platform==='win32'){
  const pkg=join(process.env.APPDATA??'','npm','node_modules','@fission-ai','openspec','package.json')
  if(existsSync(pkg)){const p=JSON.parse(readFileSync(pkg,'utf8')),bin=typeof p.bin==='string'?p.bin:p.bin.openspec;return [process.execPath,[resolve(dirname(pkg),bin),...args]]}
 }
 return [process.env.QEDA_OPENSPEC_BIN??'openspec',args]
}
async function run(args,cwd){
 const [bin,argv]=openspecCommand(args,cwd);let result
 try{result=await execute(bin,argv,{cwd,encoding:'utf8',timeout:60000,maxBuffer:2*1024*1024,env:{...process.env,OPENSPEC_TELEMETRY:'0',CI:'1'}})}catch{fail('NATIVE_CLI_COMMAND_FAILED')}
 try{return {argv:args,exitCode:0,result:JSON.parse(result.stdout)}}catch{fail('NATIVE_CLI_JSON_REQUIRED')}
}
function artifactFiles(directory,relativePrefix){
 const base=realpathSync(directory),files=[]
 const walk=p=>{for(const e of readdirSync(p,{withFileTypes:true})){
  const path=join(p,e.name),actual=realpathSync(path),rel=relative(base,actual)
  if(rel.startsWith('..')||isAbsolute(rel))fail('NATIVE_ARTIFACT_ESCAPES_CHANGE')
  if(e.isDirectory())walk(path)
  else if(/\.(?:md|ya?ml|json|html)$/.test(e.name)){
   const text=readFileSync(path,'utf8');if(Buffer.byteLength(text)>180000)fail('NATIVE_ARTIFACT_TOO_LARGE')
   files.push({path:relativePrefix+relative(directory,path).replaceAll('\\','/'),text})
  }
 }}
 walk(directory);return files.sort((a,b)=>a.path.localeCompare(b.path))
}
const repoIdentity=url=>{
 try{const u=new URL(url);if(!u.username&&!u.password&&u.protocol==='https:')return u.origin+u.pathname.replace(/\.git$/,'').replace(/\/+$/,'').toLowerCase()}catch{/* SSH URLs are matched to the explicit upstream by the project, not guessed here. */}
 return null
}
async function git(args,cwd){try{return (await execute('git',args,{cwd,encoding:'utf8',timeout:15000,env:{...process.env,GIT_TERMINAL_PROMPT:'0'}})).stdout.trim()}catch{fail('NATIVE_PROJECT_GIT_CONTEXT_UNAVAILABLE')}}

/** Read the actual consumer environment. This observer never creates changes,
 * selects a schema, edits artifacts, approves, executes Apply, or archives. */
export async function collectNativeSnapshot({projectRoot,changeName,repositoryUrl,vibeActive=false,published=false,verification=false,archiveBundle,runNative=run}={}){
 if(!vibeActive&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/.test(changeName??''))fail('EXPLICIT_NATIVE_CHANGE_REQUIRED')
 const cwd=realpathSync(resolve(projectRoot??process.cwd())),expected=repoIdentity(repositoryUrl)
 if(!expected)fail('NATIVE_PROJECT_REPOSITORY_REQUIRED')
 const remotes=await git(['remote','get-url','--all','origin'],cwd)
 if(!remotes.split(/\r?\n/).some(url=>repoIdentity(url)===expected)){
  const upstream=await git(['remote','get-url','--all','upstream'],cwd)
  if(!upstream.split(/\r?\n/).some(url=>repoIdentity(url)===expected))fail('NATIVE_PROJECT_REPOSITORY_MISMATCH')
 }
 const context=await runNative(['context','--json'],cwd),list=await runNative(['list','--json'],cwd)
 if(vibeActive){
  if(changeName||published||verification||archiveBundle)fail('VIBE_ACTIVITY_IS_NOT_A_CHANGE')
  return {project:{repositoryUrl,logicalRoot:cwd},change:null,activity:{mode:'VIBE_ACTIVE'},commands:{context,list},files:[]}
 }
 let commands,directory,archiveReceipt
 if(archiveBundle){
  if(archiveBundle.before?.change?.name!==changeName||archiveBundle.receipt?.argv?.[0]!=='archive'||archiveBundle.receipt.argv[1]!==changeName)fail('NATIVE_ARCHIVE_OBSERVATION_BUNDLE_INVALID')
  commands={...archiveBundle.before.commands,context,list};archiveReceipt=archiveBundle.receipt
  const prior=archiveBundle.before.commands.apply.result.changeDir
  directory=join(dirname(prior),'archive',archiveReceipt.result.archive.archivedAs)
 }else{
  const available=Array.isArray(list.result)?list.result:list.result.changes
  if(!Array.isArray(available)||!available.some(c=>(c.name??c.changeName)===changeName))fail('NATIVE_ACTIVE_CHANGE_NOT_FOUND')
  const status=await runNative(['status','--change',changeName,'--json'],cwd)
  const apply=await runNative(['instructions','apply','--change',changeName,'--json'],cwd)
  commands={context,list,status,apply};directory=apply.result.changeDir
 }
 if(typeof directory!=='string'||!isAbsolute(directory))fail('NATIVE_RESOLVED_CHANGE_DIRECTORY_REQUIRED')
 const prefix=archiveReceipt?'openspec/changes/archive/'+archiveReceipt.result.archive.archivedAs+'/':'openspec/changes/'+changeName+'/'
 const before=artifactFiles(directory,prefix)
 if(!archiveReceipt){
  commands.status=await runNative(['status','--change',changeName,'--json'],cwd)
  commands.apply=await runNative(['instructions','apply','--change',changeName,'--json'],cwd)
 }
 let files=artifactFiles(directory,prefix)
 if(JSON.stringify(before)!==JSON.stringify(files))fail('NATIVE_ARTIFACTS_CHANGED_DURING_OBSERVATION')
 if(verification){
  if(archiveReceipt)fail('USE_NATIVE_PRE_ARCHIVE_VERIFICATION_RESULT')
  const script=join(cwd,'openspec/scripts/qeda/qeda-verification-state.mjs')
  if(!existsSync(script))fail('PROJECT_NATIVE_VERIFICATION_SCRIPT_MISSING')
  const argv=[script,'check','--change',changeName,'--closeout','final'];let result
  try{result=await execute(process.execPath,argv,{cwd,encoding:'utf8',timeout:120000,maxBuffer:2*1024*1024})}catch{fail('NATIVE_VERIFICATION_NOT_READY')}
  commands.verification={argv:['node',...argv],exitCode:0,result:JSON.parse(result.stdout)}
 }
 const schema=commands.status.result.schemaName
 if(typeof schema!=='string')fail('NATIVE_RESOLVED_SCHEMA_REQUIRED')
 const snapshot={project:{repositoryUrl,logicalRoot:cwd},change:{name:changeName,schema},commands,files,...(archiveReceipt?{archiveReceipt}:{})}
 if(archiveReceipt){
  const root=resolve(directory,'../../../..'),caps=[...new Set(files.filter(f=>/\/specs\/[^/]+\/spec\.md$/.test(f.path)).map(f=>f.path.split('/').at(-2)))]
  for(const cap of caps){const main=join(root,'openspec/specs',cap);if(existsSync(main))snapshot.files.push(...artifactFiles(main,'openspec/specs/'+cap+'/'))}
 }
 if(published){
  // Publication is a closeout observation. Planning never hashes the worktree
  // or manufactures a fingerprint as an authorization condition.
  const planningRoot=archiveReceipt?resolve(directory,'../../../..'):resolve(directory,'../../..')
  const codeGit=await git(['rev-parse','--show-toplevel'],cwd),planGit=await git(['rev-parse','--show-toplevel'],planningRoot)
  const head=await git(['rev-parse','HEAD'],cwd)
  if(await git(['status','--porcelain','--untracked-files=normal'],cwd))fail('NATIVE_PUBLICATION_REQUIRES_COMMITTED_STATE')
  if(head!==await git(['rev-parse','HEAD'],cwd))fail('NATIVE_PUBLICATION_CHANGED_DURING_OBSERVATION')
  snapshot.publication={commit:head}
  if(realpathSync(codeGit)!==realpathSync(planGit)){
   if(await git(['status','--porcelain','--untracked-files=normal'],planningRoot))fail('NATIVE_PLANNING_PUBLICATION_REQUIRES_COMMITTED_STATE')
   const planningUrl=await git(['remote','get-url','origin'],planningRoot),planningCommit=await git(['rev-parse','HEAD'],planningRoot)
   if(!repoIdentity(planningUrl))fail('NATIVE_SHARED_STORE_REPOSITORY_REQUIRED')
   snapshot.publication.planningRepositoryUrl=planningUrl
   snapshot.publication.planningCommit=planningCommit
  }
 }
 return snapshot
}
