import 'dotenv/config'
import {createClient} from '@supabase/supabase-js'
import {getPool} from './config/db.js'
import {repository} from './repository.js'
import {app} from './controller.js'
import {bind} from './grpc.js'
import {tick,matchOffline} from './worker.js'
import {mockProviders} from './providers.js'
import {authority} from './authority.js'
import {loadVault} from './vault.js'

const env=process.env
const pool=getPool()
if(!pool)throw Error('Missing notification database')
const db=repository(pool)
const auth=createClient(env.SUPABASE_URL,env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}})
async function authenticate(token){
    const {data,error}=await auth.auth.getUser(token)
    return !error && data.user?.id && await active(data.user.id) && data.user.id
}
// Deployment must supply a current source-authority implementation. Never trust candidates alone.
const {active,authorize}=env.NOTIFICATION_OWNER_CHECKS_ENABLED==='true'?authority(env):env.NOTIFICATION_AUTHORITY_MODULE?
    authority(env,(await import(env.NOTIFICATION_AUTHORITY_MODULE)).resolve):
    {active:async()=>false,authorize:async()=>false}
const vault=loadVault(env.NOTIFICATION_DEVICE_KEY_FILE)
const options={authorize,providers:mockProviders(),vault,sessionScoped:!!authorize.batch}
if(env.NOTIFICATION_GRPC_ENABLED==='true')await bind(db,env)
app({db,authenticate,authorize,vault,delivery:env.NOTIFICATION_DELIVERY_WORKER_ENABLED==='true'?options:null,
    origin:env.CORS_ORIGIN||false}).listen(Number(env.PORT||5008),env.NOTIFICATION_BIND_HOST||'127.0.0.1')
for(const [kind,flag] of [['events','NOTIFICATION_EVENT_WORKER_ENABLED'],['jobs','NOTIFICATION_DELIVERY_WORKER_ENABLED']]){
    if(env[flag]!=='true')continue
    if(!env.NOTIFICATION_AUTHORITY_MODULE&&!authorize.batch)throw Error('Missing authority module')
    async function loop(){
        let busy=false
        try{
            busy=await tick(db,kind,kind==='jobs'&&authorize.offline?{...options,sessionScoped:false}:options)
            if(kind==='events'&&authorize.offline)busy=await matchOffline(db,authorize)||busy
        }catch{console.warn('Worker unavailable')}
        setTimeout(loop,busy?20:500)
    }
    loop()
}
