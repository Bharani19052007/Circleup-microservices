// Invoke from the repository root. No fallback to the configured pooler.
import pg from 'pg'
import {parse} from 'dotenv'
import {readFileSync} from 'node:fs'
import {resolve6} from 'node:dns/promises'
import {resolve} from 'node:path'
import {isIP} from 'node:net'
export async function direct(){
    const {SUPABASE_URL}=parse(readFileSync('services/payment-service/.env'))
    const {EXPENSE_MIGRATION_DATABASE_URL}=parse(readFileSync('.env.expense-migration'))
    const project=new URL(SUPABASE_URL).hostname
    const host='db.'+project
    const uri=new URL(EXPENSE_MIGRATION_DATABASE_URL)
    if(!/^[a-z0-9]+\.supabase\.co$/.test(project)||
        !(decodeURIComponent(uri.username)==='postgres.'+project.split('.')[0] ||
        (uri.hostname===host&&uri.username==='postgres'))||!uri.password)throw Error('configuration')
    const [addr]=await resolve6(host)
    if(isIP(addr)!==6)throw Error('IPv6')
    const ca=resolve('services/expense-service/certs/supabase-root-ca.crt')
    const password=decodeURIComponent(uri.password)
    const client=new pg.Client({host:addr,port:5432,user:'postgres',database:'postgres',password,
        ssl:{servername:host,ca:readFileSync(ca),rejectUnauthorized:true},connectionTimeoutMillis:10000,
        options:'-c default_transaction_read_only=on -c lock_timeout=3000 -c statement_timeout=30000'})
    await client.connect()
    try{
        const socket=client.connection.stream
        if(!socket.authorized||socket.remoteFamily!=='IPv6')throw Error('TLS')
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
        const {rows:[status]}=await client.query(`SELECT ssl,version,current_setting('server_version_num') AS server,
          current_setting('transaction_read_only') AS readonly,current_user='postgres' AS owner
          FROM pg_stat_ssl WHERE pid=pg_backend_pid()`)
        if(!status?.ssl || !status.owner || status.readonly!=='on')throw Error('verification')
        const env={SystemRoot:process.env.SystemRoot,Path:process.env.Path,PGHOST:host,PGHOSTADDR:addr,PGPORT:'5432',
            PGUSER:'postgres',PGDATABASE:'postgres',PGPASSWORD:password,PGSSLROOTCERT:ca,PGSSLMODE:'verify-full',
            PGOPTIONS:'-c default_transaction_read_only=on -c lock_timeout=3000',PGCONNECT_TIMEOUT:'10'}
        return {client,status,env}
    }catch(e){await client.end();throw e}
}
export const scope=['public','auth','expense_service','payment_service','group_service','location_service','media_service','messaging_service','notification_service']
export async function inventory(c){
    const rows=async(sql,args)=>(await c.query(sql,args)).rows
    const objects=await rows(`SELECT n.nspname AS schema,count(*) AS tables,
        count(*) filter(where relrowsecurity) AS rls,count(*) filter(where relforcerowsecurity) AS forced,
        (SELECT count(*) FROM pg_policies WHERE schemaname=n.nspname) AS policies,
        (SELECT count(*) FROM pg_proc WHERE pronamespace=n.oid) AS functions,
        (SELECT count(*) FROM pg_trigger t JOIN pg_class r ON r.oid=t.tgrelid WHERE r.relnamespace=n.oid AND NOT t.tgisinternal) AS triggers,
        (SELECT count(*) FROM information_schema.table_privileges WHERE table_schema=n.nspname) AS grants
        FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid WHERE n.nspname=ANY($1) AND c.relkind IN ('r','p')
        GROUP BY n.oid,n.nspname ORDER BY 1`,[scope])
    const contracts=await rows(`SELECT table_schema,table_name,string_agg(column_name||' '||data_type,', ' ORDER BY ordinal_position) fields
      FROM information_schema.columns WHERE ((table_schema='auth' AND table_name='users') OR
      (table_schema='public' AND table_name='profiles') OR (table_schema='location_service' AND table_name IN ('live_locations','location_pins')))
      AND column_name IN ('id','user_id','group_id','status','encrypted_password','last_sign_in_at','email_confirmed_at','phone_confirmed_at','suspended_at','membership_id','expires_at','started_at','is_active','email','phone')
      GROUP BY 1,2`)
    const roles=await rows("SELECT rolname,rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname IN ('notification_app','payment_app','expense_app','messaging_app') ORDER BY 1")
    const enabled=await rows('SELECT destination,enabled FROM public.account_lifecycle_destinations ORDER BY destination')
    const checks=await rows(`SELECT to_regnamespace('notification_service') IS NOT NULL AS schema_present,
      to_regrole('notification_app') IS NOT NULL AS role_present,
      EXISTS(SELECT FROM pg_constraint WHERE conrelid='public.account_lifecycle_destinations'::regclass AND pg_get_constraintdef(oid) LIKE '%notification%') AS auth007_constraint,
      EXISTS(SELECT FROM pg_proc WHERE proname='claim_account_lifecycle_deliveries' AND prosrc LIKE '%notification%') AS auth007_claim`)
    const ledgers={}
    for(const {table_schema:s} of await rows("SELECT table_schema FROM information_schema.tables WHERE table_name='schema_migrations' AND table_schema=ANY($1)",[scope])){
        ledgers[s]=await rows('SELECT version FROM '+s+'.schema_migrations ORDER BY version')
    }
    return {objects,roles,checks,contracts,enabled,ledgers}
}
