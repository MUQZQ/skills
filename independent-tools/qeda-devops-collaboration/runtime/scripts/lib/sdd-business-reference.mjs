import {sddFact,sddUserFact} from './devops-collaboration.mjs'

/** Team-qualified keys are the normal contract. Exact Issue links and globally
 * unique old keys preserve existing work without guessing by a title. */
export async function qualifiedSddFact(api,teamId,item,data,server,taskId,task,observation={}){
 const key=item.requirementKey??item.bugKey??item.url??item.gitea?.url
 const tag=`qedawork:${teamId}:${key}`
 const refs=[tag,item.externalIssue?.url,item.gitea?.url,item.url].filter(Boolean)
 if(item.kind==='US'){
   const parent=data.tasks.find(t=>t.id===item.parentId&&t.kind==='IR')
   if(parent?.requirementKey)refs.push(`qedawork:${teamId}:${parent.requirementKey}`)
 }
 if(item.sdd?.businessReferences?.includes(tag))refs.push(key)
 else if(!String(task.sources??'').includes('qedawork:')){
   if(/^https?:\/\//.test(key??''))refs.push(key)
   else{
     const owners=await api('queries','workflow.keyOwners',{key})
     if(owners.rows?.length===1&&owners.rows[0].team_id===teamId)refs.push(key)
   }
 }
 const result=observation.mode==='user-api'?sddUserFact(item,server,task,observation.account,new Date().toISOString(),refs):sddFact(item,server,taskId,task,new Date().toISOString(),refs)
 return {...result,businessReferences:[tag]}
}
