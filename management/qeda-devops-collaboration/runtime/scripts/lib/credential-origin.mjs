import {fail} from './gitea-sync-common.mjs'
/** Deployment policy bounds standing credentials independently of team policy. */
export function assertCredentialOrigin(origin,setting,env=process.env){
 const value=env[setting]
 if(value===undefined)return
 const allowed=value.split(',').map(s=>s.trim()).filter(Boolean)
 if(!allowed.includes(origin))fail('CREDENTIAL_ORIGIN_NOT_AUTHORIZED')
}
