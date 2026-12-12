#!/usr/bin/env node
import {businessItem,bindExistingIssue,replaceBusinessItem,sddFact,collaborationContext} from './lib/devops-collaboration.mjs'
import {createPlatformApi} from './lib/gitea-sync-io.mjs'
import {createGiteaWriter} from './lib/gitea-write-io.mjs'
import {isMain,options,teamNumber,parseRepository,fail,sanitizedError} from './lib/gitea-sync-common.mjs'
import {readTeamRow} from './team-reader.mjs'
import {persistTeamData} from './team-writer.mjs'
import {withRepositoryLock} from './lib/sync-lock.mjs'
import {runTeamSync} from './run-team-sync.mjs'
import {readSddTask} from './lib/qedasdd-task.mjs'
import {businessActions,runBusinessCommand} from './lib/business-command.mjs'
import {decodeFlow,firstRow} from './lib/business-events.mjs'
import {recordSddError} from './lib/sdd-sync-health.mjs'
import {bindIssue} from './lib/issue-binding.mjs'
import {assertSddSource} from './lib/sdd-source-policy.mjs'
import {writeSddFact,sameSddFacts} from './lib/sdd-fact-writer.mjs'
import {localSddConnection,saveSddConnection} from './lib/sdd-connection.mjs'
import {qualifiedSddFact} from './lib/sdd-business-reference.mjs'
import {sddUserActions,runSddUserCommand} from './lib/sdd-user-command.mjs'
import {refreshUserSdd} from './lib/sdd-registration.mjs'
import {requirementActions,runRequirementCommand} from './lib/requirement-command.mjs'
import {checkLocalAppAccess} from './lib/localapp-access.mjs'
import {bugActions,runBugCommand} from './lib/bug-command.mjs'
import {checkExecution,linkedWork} from './lib/execution-contract.mjs'
import {platformCredential,loginDevice,deviceLoginStatus,logoutDevice} from '../integrations/localapp/device-auth-client.mjs'
import {prWorkItemActions,runPrWorkItemCommand} from './lib/pr-work-item-command.mjs'

export async function main(args=process.argv.slice(2),deps={}) {
  const [action,...rest]=args
  const allBusinessActions=['login','login-status','logout','check-access',...businessActions,...requirementActions,...bugActions,...prWorkItemActions]
  if(action==='--help')return {operations:['context','bind-issue','link-sdd','refresh-sdd','sync','lock-status','release-lock',...allBusinessActions,...sddUserActions],writeFlag:'--apply',required:[],requiredForBusinessOperations:['--team-id'],accessCheckOptions:['check-access [--team-id N] [--repository URL] (read-only)'],bindingIdentity:'--id <US/BUG key or internal id>',requirementOptions:['requirement-context: read native platform instructions and confirmed snapshot','requirement-file --path <native path> [--file <text> --file-version <sha256|null> --apply]','adopt-requirement-source --id <IR> --snapshot-id <actual latest> --apply: business baseline changes use existing CCB'],nativeObservationOptions:['--project-root <actual project>','--change <existing native change>','--vibe-active (only existing native activity without change)','--output <snapshot JSON>','--verification (execute original verification-state check)','--published (require actual clean Git commits)','--archive-bundle <pre-archive snapshot plus original archiveReceipt>'],lockRecovery:'release-lock requires --apply --reconciled --run-id; reconcile the remote request first'}
  const opts=options(rest)
  const server=process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com'
  const login=async()=>{try{return await loginDevice(server,{...deps.authOptions,...(opts.flag('no-browser')?{openBrowser:null}:{}),expectedAccount:opts.value('account',undefined),...(opts.value('device-name',undefined)?{deviceName:opts.value('device-name')}:{}),onProgress:deps.onAuthProgress??(value=>process.stderr.write(JSON.stringify(value)+'\n'))})}catch(error){const named={access_denied:'LOCALAPP_AUTHORIZATION_DENIED',expired_token:'LOCALAPP_LOGIN_EXPIRED',invalid_grant:'LOCALAPP_AUTHORIZATION_INVALIDATED',LOCALAPP_AUTH_HTTP_404:'LOCALAPP_BROWSER_AUTH_NOT_AVAILABLE'};if(named[error.code])fail(named[error.code]);throw error}}
  if(action==='login-status')return {ok:true,...await deviceLoginStatus(server,{...deps.authOptions,validate:true})}
  if(action==='logout')return logoutDevice(server,deps.authOptions)
  if(action==='login')return login()
  if(!['context','bind-issue','link-sdd','refresh-sdd','sync','lock-status','release-lock',...allBusinessActions,...sddUserActions].includes(action))fail('UNKNOWN_COLLABORATION_ACTION')
  if(opts.flag('apply')&&action==='check-access')fail('READ_ONLY_ACTION_DOES_NOT_ACCEPT_APPLY')
  if(!deps.api&&!opts.flag('no-login')){
    let credential;try{credential=await platformCredential(server)}catch(error){if(error.code!=='LOCALAPP_LOGIN_REQUIRED')throw error}
    if(!credential)await login()
  }
  if(action==='check-access'){
    if(opts.flag('apply'))fail('READ_ONLY_ACTION_DOES_NOT_ACCEPT_APPLY')
    const api=deps.api??createPlatformApi({server:process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com',key:process.env.QEDAWORK_API_KEY??''})
    return checkLocalAppAccess(api,rest,{...deps,hasCredential:deps.hasCredential??Boolean(deps.api||await platformCredential(server))})
  }
  const teamId=teamNumber(opts.value('team-id'))
  if(action==='sync')return runTeamSync(rest,deps.runnerDeps)
  if(!['context','bind-issue','link-sdd','refresh-sdd','lock-status','release-lock',...allBusinessActions,...sddUserActions].includes(action))fail('UNKNOWN_COLLABORATION_ACTION')
  const api=deps.api??createPlatformApi({server:process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com',key:process.env.QEDAWORK_API_KEY??''})
  if(prWorkItemActions.includes(action))return runPrWorkItemCommand(api,action,rest,deps)
  if(bugActions.includes(action))return runBugCommand(api,action,rest,deps)
  if(requirementActions.includes(action))return runRequirementCommand(api,action,rest,deps)
  if(businessActions.includes(action))return runBusinessCommand(api,action,rest,deps)
  if(sddUserActions.includes(action))return runSddUserCommand(api,action,rest,deps)
  if(action==='lock-status'||action==='release-lock'){
    const ref=parseRepository(opts.value('url'))
    const params={instanceUrl:ref.instanceUrl,repository:ref.repository,teamId}
    if(action==='lock-status')return {ok:true,lock:await api('queries','sync_locks.get',params)}
    if(!opts.flag('apply')||!opts.flag('reconciled'))fail('LOCK_RECOVERY_REQUIRES_RECONCILIATION')
    const runId=opts.value('run-id')
    if(!/^[0-9a-f-]{36}$/.test(runId??''))fail('INVALID_LOCK_RUN_ID')
    const result=await api('mutations','sync_locks.release',{...params,runId})
    if(result?.changes!==1)fail('SYNC_LOCK_NOT_OWNED_OR_CHANGED')
    return {ok:true,released:true,teamId}
  }
  const load=deps.loadTeam??readTeamRow,persist=deps.persist??persistTeamData
  if(action==='bind-issue'){
    const row=await load(api,teamId),data=JSON.parse(row.data),item=businessItem(data,opts.value('id'))
    const user=firstRow(await api('queries','workflow.identity',{}))?.account
    const editors=typeof row.editors==='string'?JSON.parse(row.editors):row.editors??[]
    if(opts.flag('apply')&&row.owner!==user&&!editors.includes(user)){
      const requested=await api('mutations','workflow.requestBinding',{teamId,itemId:item.id,issueUrl:opts.value('issue-url'),expectedRevision:row.revision})
      if(requested?.changes!==1)fail('ISSUE_BINDING_REQUEST_REJECTED')
      return {ok:true,enqueued:true,itemId:item.id,workerRequired:true}
    }
    return bindIssue(api,teamId,item.id,opts.value('issue-url'),{apply:opts.flag('apply'),loadTeam:load,persist,writerFactory:deps.writerFactory,withLock:deps.withLock})
  }
  const execute=async()=>{
    const row=await load(api,teamId),data=JSON.parse(row.data),item=businessItem(data,opts.value('id'))
    if(linkedWork(item)&&action!=='context')await checkExecution(api,teamId,item.id,{operation:action==='refresh-sdd'?'observe':'prepare'})
    if(action==='context'){
      const workflow=decodeFlow(firstRow(await api('queries','workflow.get',{teamId,itemId:item.id})))
      return {ok:true,teamId,revision:row.revision,...collaborationContext(data,item),...(workflow?.enabled?{workflow,nextAction:workflow.state.nextAction}:{} )}
    }
    let next
    if(action==='refresh-sdd'&&item.sdd?.observationMode==='user-api'){
      const refreshed=await refreshUserSdd(api,teamId,item.id,{apply:opts.flag('apply')})
      return {ok:true,applied:opts.flag('apply'),sdd:refreshed.sdd}
    }
    {
      const own=action==='refresh-sdd'?(deps.loadConnection??localSddConnection)(teamId,item.id):null
      const server=action==='refresh-sdd'?own?.server??item.sdd?.server:opts.value('sdd-server')
      const taskId=action==='refresh-sdd'?own?.taskId??item.sdd?.taskId:opts.value('sdd-task')
      const parsed=new URL(server)
      if((parsed.protocol!=='https:'&&!(parsed.protocol==='http:'&&['localhost','127.0.0.1'].includes(parsed.hostname)))||parsed.username||parsed.password||parsed.search||parsed.hash||parsed.pathname!=='/')fail('INVALID_SDD_SERVER')
      if(!/^[A-Za-z0-9-]{1,80}$/.test(taskId??''))fail('INVALID_SDD_TASK_ID')
      const normalizedServer=parsed.origin
      await assertSddSource(api,teamId,normalizedServer)
      const readSdd=deps.readSdd??readSddTask
      try{
        const task=await readSdd(normalizedServer,taskId)
        const facts=await qualifiedSddFact(api,teamId,item,data,normalizedServer,taskId,task)
        next=replaceBusinessItem(data,item,{...item,sdd:facts})
        if(opts.flag('apply')&&!sameSddFacts(item.sdd,facts))await writeSddFact(api,teamId,item.id,facts,{persist:deps.persist,row,data:next,expectedProjectionRevision:item.sdd?.projectionRevision??0})
        if(opts.flag('apply'))(deps.saveConnection??saveSddConnection)(teamId,item.id,{server:normalizedServer,taskId,changeId:facts.changeId})
      }catch(error){
        if(opts.flag('apply')&&action==='refresh-sdd'&&error.code!=='SDD_FACT_CONFLICT')await recordSddError(api,teamId,item.id,{server:normalizedServer,taskId,projectionRevision:item.sdd?.projectionRevision??0},error,{loadTeam:load,persist:deps.persist})
        throw error
      }
    }
    if(!opts.flag('apply'))return {ok:true,dryRun:true,teamId,...collaborationContext(next,businessItem(next,item.id))}
    return {ok:true,applied:true,teamId,...collaborationContext(next,businessItem(next,item.id))}
  }
  // Binding and outbound must not race. Read target mappings only after acquiring the shared lock.
  for(let attempt=0;attempt<3;attempt++){
    try{return await execute()}catch(error){if(error.code!=='SDD_FACT_CONFLICT')throw error}
  }
  fail('SDD_FACT_RETRY_PENDING')
}
// 客户端目录链接会改变入口路径。优先由 Node 判断主模块，导入时不执行命令。
if(import.meta.main ?? isMain(import.meta.url))main().then(result=>{console.log(JSON.stringify(result,null,2));if(result.ok===false)process.exitCode=1}).catch(error=>{console.error(JSON.stringify({ok:false,error:sanitizedError(error)}));process.exitCode=1})
