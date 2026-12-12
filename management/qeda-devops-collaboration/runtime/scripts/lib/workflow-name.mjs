/** Gitea versions may expose only path@ref. Resolve the real workflow's name
 * from the same commit, never from the PR title or an unrelated default file. */
export function workflowPath(run){
 const path=String(run.path??'').split('@')[0].replace(/^\.gitea\/workflows\//,'')
 if(!/^[A-Za-z0-9_.-]+\.ya?ml$/.test(path))throw Object.assign(Error('CI_WORKFLOW_IDENTITY_UNAVAILABLE'),{code:'CI_WORKFLOW_IDENTITY_UNAVAILABLE'})
 return '.gitea/workflows/'+path
}
export function nameFromWorkflowYaml(text){
 const raw=String(text).match(/^name:\s*(.+)$/m)?.[1]?.trim()
 if(!raw||/^[|>]/.test(raw))throw Error('CI_WORKFLOW_NAME_MISSING')
 let value
 if(raw.startsWith('"')){try{value=JSON.parse(raw)}catch{throw Error('CI_WORKFLOW_NAME_INVALID')}}
 else if(raw.startsWith("'")){if(!raw.endsWith("'"))throw Error('CI_WORKFLOW_NAME_INVALID');value=raw.slice(1,-1).replaceAll("''", "'")}
 else value=raw.replace(/\s+#.*$/,'').trim()
 if(typeof value!=='string'||!value||value.length>200||/[\r\n\0]/.test(value))throw Error('CI_WORKFLOW_NAME_INVALID')
 return value
}
export async function resolveWorkflowName(run,readAtCommit){
 if(typeof run.name==='string'&&run.name.trim())return run.name
 if(typeof run.workflow_name==='string'&&run.workflow_name.trim())return run.workflow_name
 if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(run.head_sha??''))throw Error('CI_WORKFLOW_COMMIT_REQUIRED')
 const file=await readAtCommit(workflowPath(run),run.head_sha)
 return nameFromWorkflowYaml(typeof file==='string'?file:file.text)
}
