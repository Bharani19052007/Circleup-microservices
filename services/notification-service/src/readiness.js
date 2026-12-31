// Container-local readiness only. No event submission or source writes.
import {connect} from 'node:net'
import {readFileSync} from 'node:fs'
import pg from 'pg'
const env=process.env
const owner=env.NOTIFICATION_SOURCE
let client
try{
    const db=owner?env.OWNER_DATABASE_URL:env.NOTIFICATION_DATABASE_URL
    if(!db || new URL(db).search)throw Error()
    const ca=readFileSync(owner?env.OWNER_DB_CA_PATH:env.NOTIFICATION_DB_CA_PATH)
    client=new pg.Client({connectionString:db,ssl:{ca,rejectUnauthorized:true},connectionTimeoutMillis:2500})
    await client.connect()
    const schema=owner?({'auth-user-service':'public','group-service':'group_service','location-service':'location_service',
        'messaging-service':'messaging_service','expense-service':'expense_service','payment-service':'payment_service'})[owner]:'notification_service'
    const role=owner?'notification_relay_'+schema:'notification_app'
    const table=owner?'notification_destinations':'notification_matches'
    const {rows:[r]}=await client.query(`SELECT pg_has_role(current_user,$1,'USAGE') AND
        has_table_privilege(current_user,$2,'SELECT') AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication) ok
        FROM pg_roles WHERE rolname=current_user`,[role,schema+'.'+table])
    if(!r?.ok)throw Error()
    if(owner){
        const key=readFileSync(env.OWNER_DECISION_KEY_FILE)
        if(key.length!==32||!(await client.query('SELECT '+schema+'.notification_decision_ready($1) ok',[key])).rows[0].ok)throw Error()
    }
    await new Promise((ok,fail)=>{
        const s=connect({host:'127.0.0.1',port:owner?50158:50058})
        s.setTimeout(2000,()=>s.destroy(Error()))
        s.once('connect',()=>{s.end();ok()})
        s.once('error',fail)
    })
    if(!owner && !(await fetch('http://127.0.0.1:5008/health',{signal:AbortSignal.timeout(2000)})).ok)throw Error()
}catch{console.error('Notification readiness failed');process.exitCode=1}
finally{await client?.end().catch(()=>{})}
