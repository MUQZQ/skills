import {bugVersion} from './bug-versions.mjs'
/** Read-only projection of the platform's existing package/release records. */
export function platformBugVersions(data,teamId,sharedOwner){
 const byVersion=new Map()
 const put=(value,meta)=>{const version=bugVersion(value);if(!version)return;const old=byVersion.get(version);if(!old||meta.source==='release')byVersion.set(version,{version,...meta})}
 for(const p of data.packages??[])put(p.version,{source:'package',iteration:p.iteration??null,ownerTeamId:teamId})
 if(teamId===8&&sharedOwner?.id===6)for(const p of sharedOwner.data?.packages??[])if((p.teamIds??[6,8]).includes(teamId))put(p.version,{source:'package',iteration:p.iteration??null,ownerTeamId:6})
 for(const r of data.releaseRegistrations??[])if(r.teamId===teamId)put(r.releaseVersion,{source:'release',iteration:r.iteration??null,ownerTeamId:teamId})
 return [...byVersion.values()].sort((a,b)=>b.version.localeCompare(a.version,undefined,{numeric:true}))
}
export function validateBugVersionSelection(input,previous,choices){
 for(const field of ['foundInVersion','fixedInVersion'])if(Object.hasOwn(input,field)){
  const value=bugVersion(input[field],{strict:true})
  if(value&&(previous?.[field]??null)!==value&&!choices.some(c=>c.version===value))throw Error('BUG_VERSION_NOT_REGISTERED')
 }
}
