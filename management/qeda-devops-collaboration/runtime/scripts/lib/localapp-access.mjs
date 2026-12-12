import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {options,teamNumber,parseRepository,fail} from './gitea-sync-common.mjs'
import {createSddUserClient} from './qedasdd-user.mjs'
import {assertCredentialOrigin} from './credential-origin.mjs'

const execute=promisify(execFile)
const first=r=>r?.row??r?.rows?.[0]
const ref=url=>{const r=parseRepository(url);return r.instanceUrl+'/'+r.repository.toLowerCase()}
/** Existing Git credentials only; no prompting, token extraction, or test write. */
export async function probeGitRepository(url){
 const target=parseRepository(url)
 assertCredentialOrigin(target.instanceUrl,'GITEA_ALLOWED_ORIGINS')
 try{await execute('git',['ls-remote','--exit-code',url,'HEAD'],{timeout:20000,maxBuffer:128000,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'}});return {status:'ready',readable:true,writePermission:'not-tested'}}
 catch(error){if(error.code===2)return {status:'ready',readable:true,emptyHead:true,writePermission:'not-tested'};return {status:'needs_git_access',readable:false,message:'请恢复本人现有 Git 仓库访问；本次未试写，也未创建令牌。'}}
}

/** The LocalApp identity is authoritative. This check never enrolls, syncs,
 * creates records/keys, edits permissions, or grants simple delegation. */
export async function checkLocalAppAccess(api,args,{hasCredential=Boolean(process.env.QEDAWORK_API_KEY),userClientFactory=createSddUserClient,probeRepository=probeGitRepository,trustedSddOrigins=(process.env.QEDASDD_ALLOWED_ORIGINS??'https://qedai.df2cloud.com,https://qedai.df2cloud.com:60008,https://qedai07.df2cloud.com:12345').split(',').map(s=>s.trim()).filter(Boolean)}={}){
 const opts=options(args)
 if(opts.flag('apply'))fail('READ_ONLY_ACTION_DOES_NOT_ACCEPT_APPLY')
 const result={ok:false,readOnly:true,identityProvider:'LocalApp',status:'needs_authorization',checks:[],issues:[],warnings:[]}
 if(!hasCredential){result.issues.push({code:'LOCALAPP_API_AUTHORIZATION_REQUIRED',message:'沿用本人 LocalApp 账号，首次将其现有 API Key 配置到本地安全环境 QEDAWORK_API_KEY；无需注册新账号，不要把凭据发到对话里。'});return result}
 const read=async(kind,name,p)=>{if(kind!=='queries')fail('ACCESS_CHECK_WRITE_FORBIDDEN');return api(kind,name,p)}
 let identity
 try{identity=first(await read('queries','workflow.identity',{}))?.account}
 catch(error){result.issues.push({code:error.status===401||error.code==='PLATFORM_HTTP_401'?'LOCALAPP_AUTHORIZATION_INVALID':'IDENTITY_SERVICE_UNAVAILABLE',message:'本人 LocalApp 接口授权未通过，请检查授权有效性或身份服务连接。'});return result}
 if(!identity)fail('LOCALAPP_IDENTITY_REQUIRED')
 result.account=identity;result.checks.push({name:'LocalApp 本人身份',status:'ready'})
 const requested=opts.value('team-id',undefined)
 let teamId=requested===undefined?undefined:teamNumber(requested)
 if(teamId===undefined){
  const teams=(await read('queries','workflow.myTeams',{})).rows
  if(!Array.isArray(teams))fail('INVALID_OWN_TEAMS_RESPONSE')
  result.teams=teams
  if(teams.length!==1){result.status=teams.length?'choose_team':'needs_team_membership';result.issues.push({code:teams.length?'TEAM_SELECTION_REQUIRED':'TEAM_MEMBERSHIP_REQUIRED',message:teams.length?'已识别本人团队，请选择这次工作的团队后继续。':'未找到本人已加入的团队，请补充本人的团队成员关联。'});return result}
  teamId=teams[0].id
 }
 let access
 try{access=first(await read('queries','workflow.access',{teamId}))}
 catch{result.status='needs_team_access';result.issues.push({code:'TEAM_ACCESS_UNAVAILABLE',message:'无法核实所选团队权限；请核对团队选择、成员关联或连接。'});return result}
 if(access?.account!==identity||access.teamId!==teamId)fail('LOCALAPP_TEAM_IDENTITY_MISMATCH')
 result.team={id:teamId,name:access.teamName,role:access.role,memberIds:access.memberIds};result.sourceRevision=access.sourceRevision
 result.checks.push({name:'现有团队权限',status:'ready'})
 if(!access.memberIds?.length)result.warnings.push('本人尚无 members.accountId 映射，个人事项归属可能不完整；检查不会按姓名猜测或自动改绑定。')
 result.simpleDelegationAvailable=access.simpleDelegationAvailable===true
 if(!result.simpleDelegationAvailable)result.warnings.push('团队未给本人简易委托，需求按标准流程办理；这不表示账号未开通。')
 result.platformRequirementsEnabled=access.platformRequirementsEnabled===true
 if(!result.platformRequirementsEnabled)result.issues.push({code:'PLATFORM_REQUIREMENTS_NOT_ENABLED',message:'当前团队尚未为本人启用平台需求稿试点，需要补这项联动配置；无需重新注册账号。'})
 if(!access.automaticRegistrationConfigured)result.issues.push({code:'BACKGROUND_LINKAGE_NOT_CONFIGURED',message:'团队自动关联配置尚未就绪；请补团队后台配置。'})
 result.warnings.push('本次仅核对后台配置，未据此宣称后台进程正在运行。')
 const sdd=access.sddServerUrl
 if(!sdd)result.issues.push({code:'QEDASDD_NOT_CONFIGURED',message:'团队尚未配置 QEDASDD 接入地址。'})
 else if(!trustedSddOrigins.includes(sdd))result.issues.push({code:'QEDASDD_ORIGIN_NOT_AUTHORIZED',message:'QEDASDD 地址不在本机已配置的受信任服务范围；请核对接入配置，检查不会向它发送本人授权。'})
 else{
  try{const view=await userClientFactory(sdd)('/qedasdd/devops-native-list');if(!Array.isArray(view.projects))fail('INVALID_SDD_ACCESS_RESPONSE');result.checks.push({name:'QEDASDD 复用同一 LocalApp 授权',status:'ready'})}
  catch(error){result.issues.push({code:error.code==='API_USER_NOT_ENABLED'?'QEDASDD_PILOT_NOT_ENABLED':'QEDASDD_ACCESS_UNAVAILABLE',message:error.code==='API_USER_NOT_ENABLED'?'本人 LocalApp 身份有效，但尚未加入 QEDASDD 联动试点；只需放行联动权限。':'QEDASDD 的本人授权或连接未通过，请处理这一项。'})}
 }
 const url=opts.value('repository',undefined)??access.repositoryUrl
 if(!url)result.issues.push({code:'REPOSITORY_REQUIRED',message:'请提供本次业务仓库，或补充团队的仓库配置。'})
 else{
  const approved=[access.repositoryUrl,...access.allowedRepositories??[]].filter(Boolean)
  if(!approved.some(candidate=>ref(candidate)===ref(url)))result.issues.push({code:'REPOSITORY_NOT_APPROVED',message:'所选仓库不在团队现有配置范围，检查不会自动扩大仓库权限。'})
  else{const checked=await probeRepository(url);result.repository={url,selection:opts.value('repository',undefined)?'explicit':'team-default',...checked};if(checked.status==='ready')result.checks.push({name:'现有 Git 仓库只读访问',status:'ready'});else result.issues.push({code:'GIT_ACCESS_REQUIRED',message:checked.message})}
 }
 result.ok=result.issues.length===0;result.status=result.ok?'ready':'needs_attention';return result
}
