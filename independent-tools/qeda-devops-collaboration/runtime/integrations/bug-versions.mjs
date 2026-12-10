/** Local tracking metadata. It never changes release/acceptance state. */
export const BUG_VERSION_FIELDS=['foundInVersion','fixedInVersion']
export function bugVersion(value,{strict=false}={}){
 if(value===undefined||value===null||value==='')return null
 if(typeof value!=='string'||value.trim().length>100||/[\u0000-\u001f\u007f]/.test(value)){
  if(strict)throw Error('BUG_VERSION_INVALID')
  return null
 }
 return value.trim()||null
}
export function bugVersionInput(value,{create=false}={}){
 const result={}
 for(const field of BUG_VERSION_FIELDS)if(Object.hasOwn(value,field)){
  const version=bugVersion(value[field],{strict:true});if(!create||version!==null)result[field]=version
 }
 return result
}
export function fixedBugVersion(bug){
 if(Object.hasOwn(bug,'fixedInVersion'))return bugVersion(bug.fixedInVersion)
 return bug.releaseRegistrationId&&bug.releasedAt?bugVersion(bug.releaseVersion):null
}
export function explicitBugVersions(body){
 const result={}
 for(const [field,label] of [['foundInVersion','发现版本|Found in version|Affected version'],['fixedInVersion','修复版本|Fixed in version']]){
  const match=new RegExp('^(?:>\\s*)?(?:'+label+')[：:]\\s*([^\\r\\n]+)$','im').exec(String(body??''))
  if(match){const version=bugVersion(match[1].trim().replace(/^`(.*)`$/,'$1'));if(version&&!['未知','未填写','未登记','待定','N/A'].includes(version))result[field]=version}
 }
 return result
}
