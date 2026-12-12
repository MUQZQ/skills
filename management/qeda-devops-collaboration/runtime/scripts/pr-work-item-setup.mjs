#!/usr/bin/env node
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {createGiteaSource} from './lib/gitea-sync-io.mjs'
import {createGiteaWriter} from './lib/gitea-write-io.mjs'
import {options,isMain,fail,sanitizedError} from './lib/gitea-sync-common.mjs'
import {validatePrGateConfig,runPrGate,createPrGateApi} from './pr-work-item-worker.mjs'
import {PR_WORK_ITEM_CONTEXT} from './lib/pr-work-item-gate.mjs'
const version=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export async function setupPrGate(config,{api,writer,source,apply=false,expectedVersion}={}){
 const c=validatePrGateConfig(config)
 const statusToken=process.env.GITEA_PR_CHECK_TOKEN_FILE?readFileSync(process.env.GITEA_PR_CHECK_TOKEN_FILE,'utf8').trim():process.env.GITEA_PR_CHECK_TOKEN??''
 source??=createGiteaSource(c.repository,{token:process.env.GITEA_TOKEN??''})
 writer??=createGiteaWriter(c.repository,{readToken:process.env.GITEA_TOKEN??'',token:statusToken})
 const repository=await source.repository(),rules=await writer.branchProtections(),snapshot={repository,rules},snapshotVersion=version(snapshot)
 // All declared teams/actors must be explicitly configured before activation;
 // no silently skipped team may become an implicit pass in a shared repository.
 const preview=await runPrGate(api,c,{source,writer,apply:false})
 const plan={repository:repository.repository,branches:c.branches,teamIds:c.teamIds,context:PR_WORK_ITEM_CONTEXT,snapshotVersion,
  changes:c.branches.map(branch=>{const before=rules.find(r=>(r.rule_name??r.branch_name)===branch);return {branch,exists:Boolean(before),requiredApprovalsPreserved:before?.required_approvals??0,existingChecks:before?.status_check_contexts??[],requiredChecks:[...new Set([...(before?.status_check_contexts??[]),PR_WORK_ITEM_CONTEXT])],blockAdminMergeOverride:true,bypassNeedsReview:Boolean(before?.enable_bypass_allowlist)}}),preview}
 if(!apply)return {ok:true,dryRun:true,plan}
 if(expectedVersion!==snapshotVersion)fail('PR_PROTECTION_PLAN_CHANGED')
 if(plan.changes.some(c=>c.bypassNeedsReview))fail('BRANCH_PROTECTION_BYPASS_REQUIRES_REVIEW')
 // A complete preview may correctly find unlinked PRs: activating the requested
 // rule must mark those failures, not require the entire queue to be repaired first.
 // Read/permission/incomplete-snapshot errors throw above and never reach here.
 const updated=[]
 for(const branch of c.branches){
  const before=rules.find(r=>(r.rule_name??r.branch_name)===branch)
  const after=await writer.requirePrWorkItemStatus(branch,{expected:before??null,context:PR_WORK_ITEM_CONTEXT})
  updated.push({branch,requiredChecks:after.status_check_contexts})
 }
 return {ok:true,applied:true,plan,updated}
}
export async function main(args=process.argv.slice(2),deps={}){
 const opts=options(args),file=opts.value('config',process.env.QEDA_PR_GATE_CONFIG);if(!file)fail('PR_GATE_CONFIG_REQUIRED')
 return setupPrGate(JSON.parse(readFileSync(file,'utf8')),{api:deps.api??createPrGateApi(),...deps,apply:opts.flag('apply'),expectedVersion:opts.value('expected-version',undefined)})
}
if(isMain(import.meta.url))main().then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(JSON.stringify({ok:false,error:sanitizedError(e)}));process.exitCode=1})
