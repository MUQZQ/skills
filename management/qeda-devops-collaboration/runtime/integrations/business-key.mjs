/** Business numbers are display references; team/item IDs remain identities. */
export const WORK_ITEM_KEY_SOURCE='(?:RR|IR|US|BUG)(?:[0-9]{4}(?:0[1-9]|1[0-2])[0-9]{4,}|-[0-9]{4}-(?:0[1-9]|1[0-2])-[0-9]{3,})'

export function parseWorkItemKey(value){
 if(typeof value!=='string')return null
 const match=/^(RR|IR|US|BUG)(?:([0-9]{4})(0[1-9]|1[0-2])([0-9]{4,})|-([0-9]{4})-(0[1-9]|1[0-2])-([0-9]{3,}))$/.exec(value.trim())
 if(!match)return null
 const compact=Boolean(match[2]),year=match[2]??match[5],month=match[3]??match[6],sequence=Number(match[4]??match[7])
 if(Number(year)<1||!Number.isSafeInteger(sequence)||sequence<1)return null
 return {kind:match[1],month:year+'-'+month,sequence,format:compact?'compact':'legacy',key:value.trim()}
}

export function workItemKindMatches(value,kind){
 // Existing nonnumeric legacy references keep the previously accepted prefix.
 return typeof value==='string'&&(parseWorkItemKey(value)?.kind===kind||value.startsWith(kind+'-'))
}

export function nextWorkItemKey(keys,kind,now=new Date(),counters={}){
 if(!['RR','IR','US','BUG'].includes(kind)||!Number.isFinite(now.getTime()))throw Error('INVALID_BUSINESS_KEY_INPUT')
 const month=String(now.getFullYear()).padStart(4,'0')+'-'+String(now.getMonth()+1).padStart(2,'0')
 let max=Number.isSafeInteger(counters[kind+month.replace('-','')])?Math.max(0,counters[kind+month.replace('-','')]):0
 for(const key of keys){const parsed=parseWorkItemKey(key);if(parsed?.kind===kind&&parsed.month===month)max=Math.max(max,parsed.sequence)}
 if(!Number.isSafeInteger(max+1))throw Error('BUSINESS_KEY_SEQUENCE_EXHAUSTED')
 return kind+month.replace('-','')+String(max+1).padStart(4,'0')
}

/** Persisted high-water marks survive item deletion; never rewrite item keys. */
export function withBusinessKeyCounters(data){
 const counters={}
 for(const [key,value] of Object.entries(data.businessKeyCounters??{})){
  if(/^(RR|IR|US|BUG)[0-9]{4}(0[1-9]|1[0-2])$/.test(key)&&Number.isSafeInteger(value)&&value>0)counters[key]=value
 }
 for(const item of [...(data.tasks??[]),...(data.bugs??[])]){
  const parsed=parseWorkItemKey(item.requirementKey??item.bugKey)
  if(parsed){const key=parsed.kind+parsed.month.replace('-','');counters[key]=Math.max(counters[key]??0,parsed.sequence)}
 }
 if(!Object.keys(counters).length&&!data.businessKeyCounters)return data
 return JSON.stringify(counters)===JSON.stringify(data.businessKeyCounters)?data:{...data,businessKeyCounters:counters}
}

export function workItemKeysInText(text){
 return [...new Set([...String(text??'').matchAll(new RegExp('\\b'+WORK_ITEM_KEY_SOURCE+'\\b','g'))].map(match=>match[0]).filter(key=>parseWorkItemKey(key)))]
}
