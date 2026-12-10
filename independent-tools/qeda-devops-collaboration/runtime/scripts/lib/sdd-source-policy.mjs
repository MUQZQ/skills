import {fail} from './gitea-sync-common.mjs'
export const DEFAULT_SDD_SERVER='https://qedai.df2cloud.com:60008'
export function approvedSddServer(config,server){return [config?.sddServerUrl??DEFAULT_SDD_SERVER,...config?.allowedSddServers??[]].includes(server)}
export async function assertSddSource(api,teamId,server){
 const response=await api('queries','workflow.policy',{teamId}),row=response?.row??response?.rows?.[0]??response
 const config=row?.config?JSON.parse(row.config):{}
 if(!approvedSddServer(config,server))fail('UNAPPROVED_SDD_SERVER')
 return config
}
