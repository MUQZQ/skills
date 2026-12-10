import {createHash} from 'node:crypto'
import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {resolve,relative,sep} from 'node:path'
import {execFileSync} from 'node:child_process'

const hash=text=>createHash('sha256').update(text).digest('hex')
const fail=code=>{throw Error(code)}
const safe=p=>typeof p==='string'&&p.length<1000&&!p.includes('\\')&&!p.startsWith('/')&&!p.split('/').some(s=>!s||s==='.'||s==='..')&&!/[:\x00-\x1f]/.test(p)
const repository=value=>String(value).replace(/\.git$/,'').replace(/\/+$/,'').toLowerCase()

/** Import immutable input only. Native route, Apply and archive remain native. */
export function importSpecInputs({projectRoot,changeName,repositoryUrl,teamId,itemId,businessKey,source,planning,apply=false}){
 if(!projectRoot||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,239}$/.test(changeName??''))fail('EXPLICIT_NATIVE_PROJECT_AND_CHANGE_REQUIRED')
 const root=realpathSync(projectRoot)
 const remote=execFileSync('git',['remote','get-url','origin'],{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 if(repository(remote)!==repository(repositoryUrl))fail('SPEC_INPUT_REPOSITORY_MISMATCH')
 const change=resolve(root,'openspec/changes',changeName)
 const checkPath=path=>{
  if(!path.startsWith(root+sep))fail('SPEC_INPUT_OUTSIDE_PROJECT')
  let cursor=root
  for(const part of relative(root,path).split(sep)){cursor=resolve(cursor,part);if(existsSync(cursor)&&lstatSync(cursor).isSymbolicLink())fail('SPEC_INPUT_SYMLINK_REJECTED')}
 }
 checkPath(change)
 checkPath(resolve(change,'.openspec.yaml'))
 if(!existsSync(resolve(change,'.openspec.yaml'))||!/^schema:\s*\S+/m.test(readFileSync(resolve(change,'.openspec.yaml'),'utf8')))fail('EXISTING_NATIVE_CHANGE_REQUIRED')
 if(!source?.snapshot?.files?.length||source.snapshot.version!==source.version)fail('CONFIRMED_SPEC_INPUT_REQUIRED')
 const documents=[]
 for(const [area,files] of [['baseline',source.snapshot.files],['design-candidate',(planning?.files??[]).filter(f=>['PM','BA','SE','UCD','TE'].includes(f.role))]]){
  for(const f of files){
   if(!safe(f.path)||typeof f.text!=='string'||Buffer.byteLength(f.text)>180000)fail('SPEC_INPUT_FILE_INVALID')
   const digest=hash(f.text);if(f.version!==digest)fail('SPEC_INPUT_FILE_VERSION_MISMATCH')
   documents.push({area,path:f.path,sha256:digest,text:f.text})
  }
 }
 if(documents.length>100||new Set(documents.map(f=>f.area+'/'+f.path)).size!==documents.length)fail('SPEC_INPUT_FILES_AMBIGUOUS')
 documents.sort((a,b)=>(a.area+'/'+a.path).localeCompare(b.area+'/'+b.path))
 const manifest={version:1,teamId,itemId,businessKey,source:{changeId:source.changeId,platformChangeId:source.platformChangeId,snapshotId:source.snapshotId,version:source.version},candidateIsApproval:false,files:documents.map(({text,...f})=>f)}
 const bundle=hash(JSON.stringify(manifest)),prefix='openspec/changes/'+changeName+'/inputs/qedasdd/'+bundle
 const writes=[...documents.map(f=>({path:prefix+'/'+f.area+'/'+f.path,text:f.text})),{path:prefix+'/manifest.json',text:JSON.stringify(manifest,null,2)+'\n'}]
 for(const f of writes){const path=resolve(root,f.path);checkPath(path);if(existsSync(path)&&readFileSync(path,'utf8')!==f.text)fail('SPEC_INPUT_IMMUTABLE_FILE_CHANGED')}
 if(apply)for(const f of writes){const path=resolve(root,f.path);mkdirSync(resolve(path,'..'),{recursive:true});checkPath(path);if(!existsSync(path))writeFileSync(path,f.text,{flag:'wx'})}
 return {ok:true,dryRun:!apply,bundle,manifestPath:prefix+'/manifest.json',files:writes.map(f=>f.path),instructions:'已确认输入与设计候选分开保存；候选不代表批准。原生变更引用这些输入并独立形成Spec，按原Git提交到Gitea；本命令不授予Apply、验收或归档。'}
}
