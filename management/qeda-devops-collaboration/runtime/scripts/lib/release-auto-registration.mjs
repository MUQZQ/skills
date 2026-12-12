import {validateReleaseManifest,releaseManifestId,preflightTeamRegistration,applyReleaseRegistration,releaseDeliveryEvents} from './release-registration.mjs'
import {readTeamRow} from '../team-reader.mjs'
import {persistTeamData} from '../team-writer.mjs'
import {fail} from './gitea-sync-common.mjs'
import {processTeamEvents} from './business-events.mjs'

const first=r=>r?.row??r?.rows?.[0]
const releaseUrl=(r,ref)=>r.html_url??ref.instanceUrl+'/'+ref.repository+'/releases/tag/'+encodeURIComponent(r.tag_name)
const assetsOf=r=>(r.assets??[]).filter(a=>a.name&&a.browser_download_url&&Number(a.size??1)>0)
async function includesCandidate(source,tagSha,candidate){
 const targets=new Set([candidate.head,candidate.merge].filter(Boolean)),pending=[tagSha],seen=new Set()
 while(pending.length&&seen.size<256){
  const sha=pending.shift();if(targets.has(sha))return true;if(seen.has(sha))continue;seen.add(sha)
  const commit=await source.commit(sha);if(commit.sha!==sha)fail('RELEASE_COMMIT_SOURCE_MISMATCH')
  for(const parent of commit.parents??[])if(!seen.has(parent.sha))pending.push(parent.sha)
 }
 return false
}
async function assetBytes(asset,ref,{token=process.env.GITEA_TOKEN??'',fetchImpl=fetch,maxBytes=1048576}={}){
 const url=new URL(asset.browser_download_url)
 if(url.origin!==ref.instanceUrl||url.username||url.password)fail('RELEASE_ASSET_OTHER_ORIGIN')
 const response=await fetchImpl(url,{redirect:'error',headers:{...(token?{Authorization:'token '+token}:{})},signal:AbortSignal.timeout(30000)})
 if(!response.ok)fail('RELEASE_ASSET_UNREADABLE')
 if(Number(response.headers.get('content-length')??0)>maxBytes)fail('RELEASE_MANIFEST_TOO_LARGE')
 const chunks=[];let count=0
 for await(const chunk of response.body){count+=chunk.length;if(count>maxBytes)fail('RELEASE_MANIFEST_TOO_LARGE');chunks.push(chunk)}
 return Buffer.concat(chunks)
}

/** Exact accepted candidate -> actual tag SHA is sufficient for a one-PR
 * release. Aggregated/multi-PR packages require their explicit build manifest. */
export async function registerActualReleases(api,teamId,ref,releases,{source,flows,loadTeam=readTeamRow,persist=persistTeamData,fetchImpl=fetch}={}){
 const counts={registered:0,replayed:0,waiting:0,skipped:0,errors:0}
 const candidates=flows.filter(f=>f.enabled===1).map(f=>({...f,state:typeof f.state==='string'?JSON.parse(f.state):f.state}))
 for(const release of [...releases].sort((a,b)=>String(b.published_at??b.created_at).localeCompare(String(a.published_at??a.created_at)))){
  if(release.draft||release.prerelease||!release.tag_name){counts.skipped++;continue}
  let manifest,targets=[],errorVersion
  try{
   const attachment=assetsOf(release).find(a=>a.name==='devops-release-manifest.json')
   if(attachment){
    const raw=JSON.parse((await assetBytes(attachment,ref,{fetchImpl})).toString('utf8'))
    const group=raw.teams?.find(g=>g.teamId===teamId)
    if(!group||!candidates.some(f=>group.taskIds?.includes(f.item_id))){counts.skipped++;continue}
    targets=group.taskIds
    manifest=validateReleaseManifest(raw)
    if(manifest.releaseVersion!==release.tag_name||manifest.evidence.release.url!==releaseUrl(release,ref)||Date.parse(manifest.releasedAt)!==Date.parse(release.published_at??release.created_at))fail('RELEASE_MANIFEST_SOURCE_MISMATCH')
    for(const asset of manifest.evidence.assets){if(!assetsOf(release).some(a=>a.name===asset.name&&a.browser_download_url===asset.url))fail('RELEASE_ASSET_NOT_PUBLISHED')}
    const tag=await source.tag(release.tag_name),sha=tag.commit?.sha??tag.sha
    if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha??''))fail('RELEASE_TAG_COMMIT_UNKNOWN')
    const selected=candidates.filter(f=>targets.includes(f.item_id))
    if(selected.some(f=>!f.state.deliveryCandidates?.length)){counts.waiting++;continue}
    for(const flow of selected){
     const association=manifest.evidence.associations.find(a=>a.teamId===teamId&&a.taskId===flow.item_id)
     if(!association?.commits.includes(sha))fail('RELEASE_MANIFEST_TAG_COMMIT_MISSING')
     for(const candidate of flow.state.deliveryCandidates){
      if(candidate.repository?.toLowerCase()!==ref.repository.toLowerCase()||!await includesCandidate(source,sha,candidate))fail('RELEASE_TAG_EXCLUDES_CANDIDATE')
     }
    }
   }else{
    const tag=await source.tag(release.tag_name),sha=tag.commit?.sha??tag.sha
    if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha??''))fail('RELEASE_TAG_COMMIT_UNKNOWN')
    const matching=candidates.filter(f=>f.state.deliveryCandidates?.length===1&&f.state.deliveryCandidates.every(p=>p.repository?.toLowerCase()===ref.repository.toLowerCase()&&[p.head,p.merge].includes(sha)))
    if(!matching.length){counts.skipped++;continue}
    const row=await loadTeam(api,teamId),data=JSON.parse(row.data)
    const work=[...data.tasks,...data.bugs??[]]
    const selected=matching.filter(f=>work.some(t=>t.id===f.item_id&&!t.releasedAt))
    if(!selected.length){counts.skipped++;continue}
    targets=selected.map(f=>f.item_id);errorVersion=selected[0].state.deliveryVersion
    if(!assetsOf(release).length)fail('RELEASE_ARTIFACT_MISSING')
    const iterations=new Set(selected.map(f=>work.find(t=>t.id===f.item_id).iteration))
    if(iterations.size!==1)fail('RELEASE_ITERATION_REQUIRES_EXPLICIT_MANIFEST')
    manifest=validateReleaseManifest({schemaVersion:1,iteration:[...iterations][0],releaseVersion:release.tag_name,releasedAt:release.published_at??release.created_at,
     evidence:{release:{url:releaseUrl(release,ref),tag:release.tag_name},assets:assetsOf(release).map(a=>({name:a.name,url:a.browser_download_url})),
      associations:selected.map(f=>({teamId,taskId:f.item_id,reviewed:true,commits:[...new Set([...f.state.deliveryHeads,sha])],pr:{url:f.state.deliveryCandidates[0].url,number:f.state.deliveryCandidates[0].number}}))},teams:[{teamId,taskIds:targets}]})
   }
   const group=manifest.teams.find(g=>g.teamId===teamId);let row=await loadTeam(api,teamId),data=JSON.parse(row.data)
   if([...data.tasks,...data.bugs??[]].some(t=>targets.includes(t.id)&&t.releaseSyncError)){
    for(const task of [...data.tasks,...data.bugs??[]])if(targets.includes(task.id))delete task.releaseSyncError
    await persist(api,row,data);await processTeamEvents(api,teamId);row=await loadTeam(api,teamId);data=JSON.parse(row.data)
   }
   const manifestId=releaseManifestId(manifest)
   const replay=data.releaseRegistrations?.some(r=>r.manifestId===manifestId)
   if(!replay){
    const gates=await Promise.all(group.taskIds.map(itemId=>api('queries','workflow.releaseGate',{teamId,itemId})))
    if(gates.some(g=>first(g)?.ready!==1)){counts.waiting++;continue}
   }
   const prepared=preflightTeamRegistration(manifest,group,row),plan={manifest,manifestId,prepared:[prepared]}
   const events=async()=>{
    const payload=releaseDeliveryEvents(prepared,plan),written=await api('mutations','delivery.append',{teamId,events:JSON.stringify(payload)})
    if(!Number.isSafeInteger(written.changes)||written.changes<0||written.changes>payload.length)fail('DELIVERY_EVENTS_NOT_CONFIRMED')
   }
   if(replay){await events();counts.replayed++}
   else{
    const report=await applyReleaseRegistration(plan,{api,loadTeam:id=>loadTeam(api,id),emitEvents:events})
    if(report.partialFailure){if(report.teams.some(t=>t.retryable)){counts.waiting++;continue}fail('RELEASE_REGISTRATION_NOT_CONFIRMED')}
    counts.registered++
   }
   const latest=await loadTeam(api,teamId),updated=JSON.parse(latest.data)
   let changed=false;for(const task of [...updated.tasks,...updated.bugs??[]])if(targets.includes(task.id)&&task.releaseSyncError){delete task.releaseSyncError;changed=true}
   if(changed)await persist(api,latest,updated)
  }catch(error){
   if(['TEAM_CONFLICT','PLATFORM_HTTP_409'].includes(error.code)||error.status===409){counts.waiting++;continue}
   counts.errors++
   if(targets.length){
    const row=await loadTeam(api,teamId),data=JSON.parse(row.data),code=/^[A-Z][A-Z0-9_]{1,79}$/.test(error.code??'')?error.code:'RELEASE_MANIFEST_INVALID'
    let changed=false
    for(const task of [...data.tasks,...data.bugs??[]])if(targets.includes(task.id)&&!task.releasedAt){
     const flow=candidates.find(f=>f.item_id===task.id),next={code,deliveryVersion:flow?.state.deliveryVersion??errorVersion,releaseTag:release.tag_name}
     if(JSON.stringify(task.releaseSyncError)!==JSON.stringify(next)){task.releaseSyncError=next;changed=true}
    }
    if(changed)await persist(api,row,data)
   }
  }
 }
 return counts
}
