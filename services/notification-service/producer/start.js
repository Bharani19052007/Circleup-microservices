// Run one worker per producer, inside that producer's trust boundary.
import pg from 'pg'
import {readFileSync} from 'node:fs'
import {createClient} from '@supabase/supabase-js'
import {prefix,direction} from '../src/ownerContract.js'
import {schemas} from './ownership.js'
import {serveOwner} from './owner.js'
import {relay} from './relay.js'
import {activation} from './activation.js'
const env=process.env
const source=env.NOTIFICATION_SOURCE
const {listen,producer}=activation(env)
if(listen){
    if(!Object.hasOwn(schemas,source))throw Error('Invalid owner')
    const decisionKey=readFileSync(env.OWNER_DECISION_KEY_FILE)
    if(decisionKey.length!==32)throw Error('Expected a dedicated 32-byte owner decision key')
    if(!env.OWNER_DATABASE_URL||new URL(env.OWNER_DATABASE_URL).search)throw Error('Expected dedicated owner URL without overrides')
    const pool=new pg.Pool({connectionString:env.OWNER_DATABASE_URL,ssl:{rejectUnauthorized:true,
        ca:readFileSync(env.OWNER_DB_CA_PATH)},statement_timeout:5000,connectionTimeoutMillis:3000})
    pool.on('error',()=>console.warn('Owner pool unavailable'))
    async function transaction(fn,id=''){
        const c=await pool.connect()
        try{
            await c.query('BEGIN')
            await c.query('SET LOCAL search_path=pg_catalog,'+schemas[source])
            await c.query("SELECT set_config('app.current_user_id',$1,true),set_config('app.service_scope','service',true)",[id])
            const result=await fn({query:c.query.bind(c),decisionKey})
            await c.query('COMMIT')
            return result
        }catch(err){await c.query('ROLLBACK').catch(()=>{});throw err}
        finally{c.release()}
    }
    const auth=source==='group-service'?createClient(env.SUPABASE_URL,env.SUPABASE_PUBLISHABLE_KEY,
        {auth:{persistSession:false,autoRefreshToken:false}}):null
    await serveOwner(env,{source,transaction,verify:async token=>(await auth.auth.getUser(token)).data.user})
    if(producer){
        const sender=relay({source,transaction,caPath:env.NOTIFICATION_GRPC_CA_PATH,
            key:direction(env,prefix(source)+'_TO_NOTIFICATION_GRPC_KEY')})
        async function poll(){
            let busy=false
            try{busy=await sender.drain()}catch{console.warn('Notification relay unavailable')}
            setTimeout(poll,busy?10:1000)
        }
        poll()
    }
}
