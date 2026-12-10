import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
const hash=value=>createHash('sha256').update(String(value)).digest('hex').slice(0,24)
function pathFor(teamId,itemId){
 const home=process.env.QEDA_TASK_CONFIG_HOME??join(homedir(),'.config','qedasdd')
 return join(home,'devops-links',hash(process.env.QEDAWORK_SERVER_URL??'https://qedai.df2cloud.com:60008'),String(teamId),hash(itemId)+'.json')
}
/** Local observer handle, not business state or a copy of credentials. */
export function localSddConnection(teamId,itemId){
 try{return JSON.parse(readFileSync(pathFor(teamId,itemId),'utf8'))}catch{return null}
}
export function saveSddConnection(teamId,itemId,connection){
 const file=pathFor(teamId,itemId);mkdirSync(dirname(file),{recursive:true,mode:0o700})
 writeFileSync(file,JSON.stringify({server:connection.server,taskId:connection.taskId,changeId:connection.changeId}),{mode:0o600})
}
