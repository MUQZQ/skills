/** Planned estimates only. No elapsed time, attendance or progress conversion. */
export const STANDARD_MONTH_DAYS=22.5
export function planningMonth(value){
 const m=typeof value==='string'?/^(\d{4})[-.](0[1-9]|1[0-2])(?:$|[.-])/.exec(value):null
 return m&&m[1]!=='0000'?m[1]+'-'+m[2]:null
}
export function currentPlanningMonth(){
 const p=new Intl.DateTimeFormat('en',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).formatToParts(new Date())
 return p.find(p=>p.type==='year').value+'-'+p.find(p=>p.type==='month').value
}
export function monthlyAllocation(member,month){
 if(member.hidden)return 0
 const entries=Object.entries(member.monthlyAllocations??{}).filter(([m,n])=>planningMonth(m)===m&&m<=month&&typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1).sort(([a],[b])=>b.localeCompare(a))
 if(entries.length)return entries[0][1]
 if(typeof member.defaultAllocation==='number'&&Number.isFinite(member.defaultAllocation)&&member.defaultAllocation>=0&&member.defaultAllocation<=1)return member.defaultAllocation
 const legacy=member.monthlyCapacity
 return typeof legacy==='number'&&Number.isFinite(legacy)&&legacy>=0&&legacy!==25?legacy/STANDARD_MONTH_DAYS:1
}
export function monthEstimate(item,month){
 if(item.workflowCancelled||item.requirementStatus==='cancelled')return 0
 if(item.monthlyEstimates&&typeof item.monthlyEstimates==='object'&&Object.keys(item.monthlyEstimates).length)return Math.max(0,Number(item.monthlyEstimates[month])||0)
 return planningMonth(item.iteration)===month?Math.max(0,Number(item.workload)||0):0
}
export function planningLeaves(data){
 return [...(data.tasks??[]).filter(t=>!['RR','IR'].includes(t.kind)),...(data.bugs??[])].filter(i=>!i.workflowCancelled&&i.requirementStatus!=='cancelled')
}
const round=n=>Math.round(n*10000)/10000
export function monthlyPlan(data,month){
 if(typeof month!=='string'||planningMonth(month)!==month)throw Error('INVALID_PLANNING_MONTH')
 const leaves=planningLeaves(data),planned=leaves.map(i=>({id:i.id,kind:i.bugKey?'BUG':'US',key:i.requirementKey??i.bugKey,title:i.title,assigneeId:i.assigneeId??null,days:monthEstimate(i,month),totalEstimate:Math.max(0,Number(i.workload)||0)}))
 const members=(data.members??[]).map(m=>{
  const allocation=monthlyAllocation(m,month),capacity=round(STANDARD_MONTH_DAYS*allocation),items=planned.filter(i=>i.assigneeId===m.id&&i.days>0),days=round(items.reduce((n,i)=>n+i.days,0))
  return {id:m.id,name:m.name,accountId:m.accountId??null,hidden:Boolean(m.hidden),allocation,capacity,days,pct:capacity>0?round(days/capacity*100):days>0?null:0,invalidAllocation:allocation>1,items}
 })
 const doneStages=new Set((data.stages??[]).filter(s=>s.isDone).map(s=>s.id)),pending=leaves.filter(i=>!doneStages.has(i.stageId)&&i.status!=='closed'&&!i.releaseVersion)
 const capacity=round(members.reduce((n,m)=>n+m.capacity,0)),days=round(planned.reduce((n,i)=>n+i.days,0)),known=new Set(members.filter(m=>m.capacity>0).map(m=>m.id))
 return {month,standardDays:STANDARD_MONTH_DAYS,people:members.filter(m=>m.allocation>0).length,fte:round(members.reduce((n,m)=>n+m.allocation,0)),capacity,days,pct:capacity>0?round(days/capacity*100):days>0?null:0,overloadDays:round(Math.max(0,days-capacity)),unassignedDays:round(planned.filter(i=>!known.has(i.assigneeId)).reduce((n,i)=>n+i.days,0)),unestimated:pending.filter(i=>planningMonth(i.iteration)===month&&!(Number(i.workload)>0)).length,unscheduled:pending.filter(i=>!planningMonth(i.iteration)&&!Object.keys(i.monthlyEstimates??{}).length).length,members}
}
export function validatePlanningData(data){
 for(const m of data.members??[]){
  if(m.defaultAllocation!==undefined&&(!Number.isFinite(m.defaultAllocation)||m.defaultAllocation<0||m.defaultAllocation>1))throw Error('INVALID_MONTHLY_ALLOCATION')
  if(m.monthlyAllocations!==undefined){
   if(!m.monthlyAllocations||typeof m.monthlyAllocations!=='object'||Array.isArray(m.monthlyAllocations))throw Error('INVALID_MONTHLY_ALLOCATION')
   for(const [month,n]of Object.entries(m.monthlyAllocations))if(planningMonth(month)!==month||typeof n!=='number'||!Number.isFinite(n)||n<0||n>1)throw Error('INVALID_MONTHLY_ALLOCATION')
  }
 }
 for(const i of planningLeaves(data)){
  if(i.workload!=null&&(typeof i.workload!=='number'||!Number.isFinite(i.workload)||i.workload<0))throw Error('INVALID_WORKLOAD')
  if(i.monthlyEstimates===undefined)continue
  if(!i.monthlyEstimates||typeof i.monthlyEstimates!=='object'||Array.isArray(i.monthlyEstimates))throw Error('INVALID_MONTHLY_ESTIMATE')
  let sum=0
  for(const [month,n]of Object.entries(i.monthlyEstimates)){if(planningMonth(month)!==month||typeof n!=='number'||!Number.isFinite(n)||n<0)throw Error('INVALID_MONTHLY_ESTIMATE');sum+=n}
  if(sum>Math.max(0,Number(i.workload)||0)+1e-8)throw Error('MONTHLY_ESTIMATE_EXCEEDS_TOTAL')
 }
}
