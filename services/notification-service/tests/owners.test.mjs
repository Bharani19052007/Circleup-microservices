import {migrateProducer} from '../producer/migrate.js'
import {restrictedOwners} from './restricted-owners.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import pg from 'pg'
import grpc from '@grpc/grpc-js'
import {owned,contexts,schemas} from '../producer/ownership.js'
import {ownerHandlers} from '../producer/owner.js'
import {resolveBatch} from '../src/resolve.js'
import {runMigrations} from '../src/config/migrate.js'
import {repository} from '../src/repository.js'
import {submit,syncScoped} from '../src/service.js'
import {tick,matchOffline} from '../src/worker.js'
import {randomBytes} from 'node:crypto'
import {decide} from '../producer/offline.js'
import {offlineAllowed} from '../src/resolve.js'
import {mockProviders} from '../src/providers.js'
import {updatePrefs} from '../src/repository.js'
import {Owner} from '../src/ownerContract.js'

const a=randomUUID(), b=randomUUID(),g=randomUUID(),r=randomUUID(),m=randomUUID()
const file=path=>readFileSync(new URL(path,import.meta.url),'utf8')
test('owner metadata rejects unknown, duplicate, invalid and unrelated callers',async()=>{
    const key='b'.repeat(64)
    const handler=ownerHandlers({source:'expense-service',key})
    const md=new grpc.Metadata()
    const invoke=(code,method='Resolve')=>handler[method]({metadata:md,request:{user_id:a,event_ids:[m]}},err=>assert.equal(err.code,code))
    await invoke(16)
    md.set('x-service-name','auth-user-service')
    md.set('x-service-key',key)
    await invoke(16)
    md.set('x-service-name','notification-service')
    md.set('x-service-key','invalid')
    await invoke(16)
    md.set('x-service-key',key)
    await invoke(7,'CheckContext')
    md.add('x-service-key',key)
    await invoke(16)
})
test('owner TLS lane authenticates callers and restricts group context',{skip:!process.env.CU_TEST_TLS},async t=>{
    const path=process.env.CU_TEST_TLS+'/'
    const server=new grpc.Server(),key='c'.repeat(64)
    server.addService(Owner.service,ownerHandlers({source:'payment-service',key,
        transaction:async fn=>fn({query:async()=>({rows:[{event_id:m,resource_id:r}]})})}))
    const creds=grpc.ServerCredentials.createSsl(null,[{private_key:readFileSync(path+'server1.key'),cert_chain:readFileSync(path+'server1.pem')}])
    const port=await new Promise((ok,fail)=>server.bindAsync('127.0.0.1:0',creds,(err,p)=>err?fail(err):ok(p)))
    t.after(()=>server.forceShutdown())
    const client=new Owner('127.0.0.1:'+port,grpc.credentials.createSsl(readFileSync(path+'ca.pem')),{'grpc.ssl_target_name_override':'waterzooi.test.google.be'})
    t.after(()=>client.close())
    const md=new grpc.Metadata()
    const invoke=method=>new Promise((ok,fail)=>client[method]({user_id:a,event_ids:[m]},md,{deadline:Date.now()+3000},(err,out)=>err?fail(err):ok(out)))
    await assert.rejects(invoke('Resolve'),{code:16})
    md.set('x-service-name','notification-service')
    md.set('x-service-key',key)
    await assert.rejects(invoke('AuthorizeDelivery'),{code:7})
    assert.equal((await invoke('Resolve')).allowed[0].resource_id,r)
    await assert.rejects(invoke('CheckContext'),{code:7})
    md.add('x-service-key',key)
    await assert.rejects(invoke('Resolve'),{code:16})
})
test('migrated producers and current recipient authority',{skip:!process.env.CU_TEST_PORT},async t=>{
    const config={host:'127.0.0.1',port:Number(process.env.CU_TEST_PORT),database:'cu13_disposable',user:'postgres',password:'fixture-only'}
    const root=new pg.Client(config)
    await root.connect()
    const database='cu1311_owners_'+process.pid
    await root.query('CREATE DATABASE '+database)
    await root.end()
    config.database=database
    const c=new pg.Client(config)
    await c.connect()
    t.after(()=>c.end())
    const sql=(s,p)=>c.query(s,p)
    await sql(`DO $$ BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('circleup.test.roles',0));
      IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
      IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
      IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
      END $$;
      CREATE SCHEMA messaging_service;
      CREATE TABLE messaging_service.schema_migrations(version text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now());
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,encrypted_password text,last_sign_in_at timestamptz,email text,
          email_confirmed_at timestamptz,phone text,phone_confirmed_at timestamptz);
      CREATE TABLE public.profiles(id uuid PRIMARY KEY REFERENCES auth.users(id),email text,role text,full_name text,avatar_url text);
      CREATE SCHEMA location_service;
      CREATE TABLE location_service.live_locations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,
       group_id uuid NOT NULL,latitude float8,longitude float8,is_active boolean,started_at timestamptz,updated_at timestamptz,
       expires_at timestamptz,UNIQUE(user_id,group_id));
      CREATE TABLE location_service.location_pins(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,
       group_id uuid NOT NULL,latitude float8,longitude float8,label text,created_at timestamptz DEFAULT now());`)
    await runMigrations(c)
    const capabilities=Object.fromEntries(Object.keys(schemas).map(name=>[name,randomBytes(32)]))
    const versions={'auth-user':[1,3,5,6,7],group:[1,2,3],messaging:[1,2,3,4],location:[1],expense:[1,2,3,4,5],payment:[1,2,3]}
    for(const [name,nums] of Object.entries(versions)){
        const dir=new URL('../../'+name+'-service/migrations/',import.meta.url)
        for(const path of readdirSync(dir).sort().filter(f=>nums.includes(Number(f.slice(0,3))) && !f.includes('.down.'))){
            try{await sql(file(new URL(path,dir)))}catch(err){throw Error(name+' '+path+' '+err.message)}
        }
        const schema=schemas[name+'-service']
        const state=async()=> (await sql(`SELECT relname,relrowsecurity,relforcerowsecurity,
          ARRAY(SELECT x::text FROM unnest(relacl) x ORDER BY 1) AS acl,
          ARRAY(SELECT row_to_json(p)::text FROM pg_policies p WHERE p.schemaname=$1 AND p.tablename=relname ORDER BY 1) AS policies
          FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r'
          AND relname NOT IN ('notification_destinations','notification_migration_history','notification_decision_verifier') ORDER BY 1`,[schema])).rows
        const before=await state()
        const source=name+'-service'
        const install=()=>migrateProducer(c,source)
        const original=c.query.bind(c)
        c.query=(query,...args)=>original(query.includes?.('CREATE POLICY notification_relay_queue')?'SELECT 1/0':query,...args)
        try{await assert.rejects(install(),{code:'22012'})}finally{c.query=original}
        assert.equal((await sql('SELECT to_regclass($1) obj',[schema+'.notification_destinations'])).rows[0].obj,null)
        const peer=new pg.Client(config)
        await peer.connect()
        try{
            const results=await Promise.all([install(),migrateProducer(peer,source)])
            assert.deepEqual(results.sort(),[false,true])
        }finally{await peer.end()}
        assert.equal(await install(),false)
        assert.deepEqual(await state(),before)
        await sql('INSERT INTO '+schema+'.notification_decision_verifier(digest) VALUES(sha256($1))',[capabilities[source]])
        assert.equal((await sql('SELECT 1 FROM '+schema+'.notification_destinations')).rowCount,0)
    }
    await t.test('owner verifier registration replay, conflict, authorization and rotation',async()=>{
        for(const [source,schema] of Object.entries(schemas)){
            const original=capabilities[source],next=randomBytes(32),wrong=randomBytes(32),rolled=randomBytes(32)
            const table=schema+'.notification_decision_verifier'
            const ready=async key=>(await sql('SELECT '+schema+'.notification_decision_ready($1) ok',[key])).rows[0].ok
            const register=key=>sql(`INSERT INTO ${table}(singleton,digest) VALUES(true,sha256($1))
                ON CONFLICT(singleton) DO UPDATE SET digest=EXCLUDED.digest
                WHERE ${table}.digest=EXCLUDED.digest RETURNING singleton`,[key])
            const rotate=(expected,key)=>sql(`UPDATE ${table} SET digest=sha256($2)
                WHERE singleton AND digest=sha256($1) RETURNING singleton`,[expected,key])
            const remove=expected=>sql(`DELETE FROM ${table} WHERE singleton AND digest=sha256($1)
                RETURNING singleton`,[expected])
            assert.equal((await remove(original)).rowCount,1)
            assert.equal((await register(original)).rowCount,1)
            assert.equal((await register(original)).rowCount,1)
            assert.equal((await register(wrong)).rowCount,0)
            assert.equal(await ready(original),true)
            assert.equal((await ready(wrong)),false)
            assert.equal((await rotate(wrong,next)).rowCount,0)
            assert.equal((await remove(wrong)).rowCount,0)

            const relay='notification_relay_'+schema
            const other=Object.values(schemas).find(name=>name!==schema)
            await sql('SET ROLE '+relay)
            try{
                await assert.rejects(sql(`INSERT INTO ${table}(singleton,digest) VALUES(true,sha256($1))`,[next]),{code:'42501'})
                await assert.rejects(sql(`INSERT INTO ${other}.notification_decision_verifier(singleton,digest)
                    VALUES(true,sha256($1))`,[next]),{code:'42501'})
                await assert.rejects(sql(`DELETE FROM ${table} WHERE singleton`),{code:'42501'})
            }finally{await sql('RESET ROLE')}

            await sql('BEGIN')
            assert.equal((await rotate(original,rolled)).rowCount,1)
            await sql('ROLLBACK')
            assert.equal(await ready(original),true)
            assert.equal(await ready(rolled),false)
            assert.equal((await rotate(original,next)).rowCount,1)
            assert.equal(await ready(original),false)
            assert.equal(await ready(next),true)
            assert.equal((await remove(original)).rowCount,0)
            assert.equal((await remove(next)).rowCount,1)
            assert.equal(await ready(next),false)
            assert.equal((await register(original)).rowCount,1)
        }
    })
    await migrateProducer(c,'auth-user-service',{contacts:true})
    await sql(`CREATE TRIGGER notify_security AFTER UPDATE OF encrypted_password,last_sign_in_at ON auth.users
        FOR EACH ROW EXECUTE FUNCTION public.capture_auth_notification();
        ALTER TABLE auth.users DISABLE TRIGGER notify_security`)
    const triggers=(await sql("SELECT tgrelid::regclass AS rel,tgname AS name,tgenabled FROM pg_trigger WHERE tgname LIKE 'notify_%' OR tgname LIKE 'forward_new_%'")).rows
    assert.equal(triggers.length,10)
    for(const item of triggers){
        assert.equal(item.tgenabled,'D')
        await sql('ALTER TABLE '+item.rel+' ENABLE TRIGGER '+item.name)
    }
    await sql('INSERT INTO auth.users(id) VALUES($1),($2)',[a,b])
    await sql('INSERT INTO profiles(id) VALUES($1),($2)',[a,b])
    await sql('UPDATE auth.users SET last_sign_in_at=now() WHERE id=$1',[a])
    await sql("UPDATE auth.users SET encrypted_password='fixture-change' WHERE id=$1",[a])
    await sql("UPDATE profiles SET status='suspended' WHERE id=$1",[a])
    await sql("UPDATE profiles SET status='active' WHERE id=$1",[a])
    await sql('INSERT INTO group_service.groups(id,name,owner_id) VALUES($1,\'Sample\',$2)',[g,a])
    await sql("INSERT INTO group_service.group_members(id,group_id,user_id,role) VALUES($1,$2,$3,'OWNER'),(gen_random_uuid(),$2,$4,'MEMBER')",[m,g,a,b])
    await sql("INSERT INTO group_service.group_invitations(group_id,invited_by,invite_type,recipient) VALUES($1,$2,'EMAIL','invite@example.invalid')",[g,a])
    await sql("UPDATE group_service.groups SET name='Revised' WHERE id=$1",[g])
    await sql("INSERT INTO messaging_service.conversations(id,type,group_id,created_by) VALUES($1,'group',$2,$3)",[r,g,a])
    await sql("INSERT INTO messaging_service.conversation_participants(conversation_id,user_id) VALUES($1,$2),($1,$3)",[r,a,b])
    await sql("SET ROLE messaging_app")
    await sql("SELECT set_config('app.current_user_id',$1,false)",[a])
    await sql("INSERT INTO messaging_service.messages(conversation_id,seq,sender_id,client_msg_id,body) VALUES($1,1,$2,gen_random_uuid(),'secret text')",[r,a])
    await sql('RESET ROLE')
    await sql("INSERT INTO location_service.location_pins(user_id,group_id,membership_id,label) VALUES($1,$2,$3,'secret label')",[a,g,m])
    await sql("INSERT INTO location_service.live_locations(user_id,group_id,membership_id,is_active,started_at,expires_at) VALUES($1,$2,$3,true,now(),now()+interval '1 hour')",[a,g,m])
    await sql("SELECT set_config('app.current_group_id',$1,false)",[g])
    await sql("BEGIN; SET LOCAL ROLE expense_app")
    await sql("INSERT INTO expense_service.expenses(id,group_id,created_by,paid_by,description,amount_minor,split_method,expense_date,client_expense_id) VALUES($1,$2,$3,$3,'Example',100,'equal',current_date,gen_random_uuid())",[r,g,a])
    await sql("INSERT INTO expense_service.expense_participants(expense_id,group_id,user_id,share_minor) VALUES($1,$2,$3,100)",[r,g,b])
    await sql("INSERT INTO expense_service.expense_event_outbox(group_id,event_type,payload) VALUES($1,'expense.created',$2)",[g,{expenseId:r}])
    await sql("INSERT INTO expense_service.expense_event_outbox(group_id,event_type,payload) VALUES($1,'expense.updated',$2)",[g,{expenseId:r}])
    await sql(`INSERT INTO expense_service.expense_settlements(id,group_id,from_user_id,to_user_id,amount_minor,created_by,client_settlement_id)
        VALUES($1,$2,$3,$4,100,$3,gen_random_uuid())`,[r,g,a,b])
    for(const type of ['settlement.recorded','settlement.confirmed']){
        await sql('INSERT INTO expense_service.expense_event_outbox(group_id,event_type,payload) VALUES($1,$2,$3)',[g,type,{settlementId:r}])
    }
    await sql('RESET ROLE')
    await sql('COMMIT; SET ROLE payment_app')
    await sql("INSERT INTO payment_service.payment_requests(id,group_id,payer_user_id,recipient_user_id,created_by,amount_minor,currency,description,provider,idempotency_key,expires_at) VALUES($1,$2,$3,$4,$3,100,'INR','Example','mock_sandbox',gen_random_uuid(),now()+interval '1 day')",[r,g,a,b])
    await sql("INSERT INTO payment_service.payment_event_outbox(group_id,event_type,payload) VALUES($1,'payment.request_created',$2)",[g,{paymentRequestId:r}])
    await sql(`INSERT INTO payment_service.payment_attempts(id,payment_request_id,group_id,payer_user_id,provider,provider_order_id,client_attempt_id,amount_minor,currency)
        VALUES($1,$1,$2,$3,'mock_sandbox','mock-order',gen_random_uuid(),100,'INR')`,[r,g,a])
    await sql(`INSERT INTO payment_service.payment_transactions(id,payment_request_id,payment_attempt_id,group_id,payer_user_id,recipient_user_id,
        provider,provider_order_id,provider_transaction_id,amount_minor,currency,status)
        VALUES($1,$1,$1,$2,$3,$4,'mock_sandbox','mock-order','mock-payment',100,'INR','confirmed')`,[r,g,a,b])
    for(const type of ['payment.failed','payment.confirmed','payment.refunded']){
        await sql('INSERT INTO payment_service.payment_event_outbox(group_id,event_type,payload) VALUES($1,$2,$3)',[g,type,{paymentRequestId:r,paymentTransactionId:r}])
    }
    await sql('RESET ROLE')
    const events=[]
    for(const [source,schema] of Object.entries(schemas)){
        c.decisionKey=capabilities[source]
        await sql('SET ROLE notification_relay_'+schema)
        await sql('SET search_path=pg_catalog,'+schema)
        const {rows}=await sql('SELECT envelope FROM notification_destinations')
        assert(rows.length>0,source)
        for(const {envelope:e} of rows){
            assert(!/secret|invite@|amount|latitude|longitude|password_hash/.test(JSON.stringify(e)))
            if(source==='messaging-service')assert.deepEqual(e.recipient_user_ids,[b])
            await sql("SELECT set_config('app.current_user_id',$1,false)",[e.recipient_user_ids[0]||b])
            if(e.event_type==='group.invitation_received'){
                assert.equal((await owned(c,source,b,[e.event_id],{email:'invite@example.invalid'})).length,0)
                assert.equal((await owned(c,source,b,[e.event_id],{email:'invite@example.invalid',email_confirmed_at:'verified'})).length,1)
            }else{
                const target=e.recipient_user_ids[0]||b
                assert.equal((await owned(c,source,target,[e.event_id])).length,1,source)
                assert.equal((await owned(c,source,randomUUID(),[e.event_id])).length,0)
            }
            events.push(e)
        }
        await sql('RESET ROLE')
    }
    await sql('RESET search_path')
    assert.equal(new Set(events.map(e=>e.event_type)).size,17)
    const count=async()=>Number((await sql('SELECT count(*) FROM group_service.notification_destinations')).rows[0].count)
    const before=await count()
    await sql("BEGIN; UPDATE group_service.groups SET name='Rollback'; ROLLBACK")
    assert.equal(await count(),before)
    const pool=new pg.Pool({...config,options:'-c role=notification_app'})
    t.after(()=>pool.end())
    const db=repository(pool)
    const call=async(source,method,request)=>{
        c.decisionKey=capabilities[source]
        await sql('SET search_path=pg_catalog,'+schemas[source])
        await sql("SELECT set_config('app.current_user_id',$1,false)",[request.user_id])
        return method==='Resolve'?owned(c,source,request.user_id,request.event_ids):contexts(c,request.user_id,request.items)
    }
    const auth={batch:(id,rows,token)=>resolveBatch(call,async()=>true,id,rows,token)}
    const scoped=events.filter(e=>e.group_id)
    for(const e of scoped){
        await db.service(q=>submit(q,e))
        await tick(db,'events',{sessionScoped:true})
    }
    await db.user(b,q=>updatePrefs(q,b,{email_enabled:true}))
    const keys=Object.fromEntries(Object.keys(schemas).map(name=>[name,randomBytes(32)]))
    const tlsCall=await restrictedOwners(t,sql,config,events,keys,capabilities)
    const offlineCall=tlsCall|| (async(source,method,request)=>{
        assert.equal(method,'AuthorizeDelivery')
        await sql('SET ROLE notification_relay_'+schemas[source])
        try{
            c.decisionKey=capabilities[source]
            await sql('SET search_path=pg_catalog,'+schemas[source])
            await sql("SELECT set_config('app.current_user_id',$1,false)",[request.user_id])
            return await decide(c,source,request,keys)
        }finally{await sql('RESET ROLE')}
    })
    const offline=Object.assign((id,n)=>offlineAllowed(offlineCall,async()=>true,id,n),{offline:true})
    const payment=events.find(e=>e.event_type==='payment.requested')
    await t.test('TLS owner processes reject a bearer, unrelated groups and changed resources',{skip:!tlsCall},async()=>{
        const request={...payment,source:payment.source_service,user_id:b}
        await assert.rejects(tlsCall(request.source,'AuthorizeDelivery',request,true),{code:7})
        const proof=await tlsCall(request.source,'AuthorizeDelivery',request)
        const groupCheck=async p=>(await tlsCall('group-service','AuthorizeDelivery',{...request,proof:p})).allowed
        assert.equal(await groupCheck(proof),true)
        assert.equal(await groupCheck({...proof,expires:String(Date.now()-1)}),false)
        assert.equal(await groupCheck({...proof,tag:'0'.repeat(64)}),false)
        assert(!await offline(b,{...payment,group_id:randomUUID()}))
        assert(!await offline(b,{...payment,resource_id:randomUUID()}))
        assert(await offline(b,payment))
    })
    await t.test('offline ownership, invite confirmation, expiry and replay binding',async()=>{
        assert(await offline(b,payment))
        assert(!await offline(b,events.find(e=>e.event_type==='location.pin_created')))
        assert(!await offline(randomUUID(),payment))
        const invite=events.find(e=>e.event_type==='group.invitation_received')
        assert(!await offline(b,invite))
        await sql("UPDATE auth.users SET email='invite@example.invalid',email_confirmed_at=now() WHERE id=$1",[b])
        assert(await offline(b,invite))
        assert(!await offline(a,invite))
        await sql("UPDATE auth.users SET email_confirmed_at=null WHERE id=$1",[b])
        assert(!await offline(b,invite))
        const request={...payment,source:payment.source_service,user_id:b}
        const proof=await offlineCall(request.source,'AuthorizeDelivery',request)
        assert(!(await decide(c,'group-service',{...request,proof},keys,Date.now()+6000)).allowed)
        assert(!(await decide(c,'group-service',{...request,user_id:a,proof},keys)).allowed)
        assert(!(await decide(c,'group-service',{...request,group_id:randomUUID(),proof},keys)).allowed)
        assert(!(await offlineAllowed(offlineCall,async()=>false,b,payment)))
    })
    await t.test('offline matching without JWT, duplicate protection and dispatch race',async()=>{
        for(let i=0;i<60 && await matchOffline(db,offline);i++){}
        assert.equal(await matchOffline(db,offline),false)
        assert((await db.user(b,q=>q('SELECT id FROM notifications'))).length>0)
        assert((await db.service(q=>submit(q,payment))).duplicate)
        const capture=mockProviders()
        let checks=0
        const race=Object.assign(async()=>++checks===1,{offline:true})
        await tick(db,'jobs',{authorize:race,providers:capture})
        assert.equal(checks,2)
        assert.equal(capture.sent.size,0)
        await tick(db,'jobs',{authorize:offline,providers:capture})
        assert.equal(capture.sent.size,1)
        await db.user(b,q=>updatePrefs(q,b,{email_enabled:false}))
        assert(await tick(db,'jobs',{authorize:offline,providers:capture}))
        assert.equal(capture.sent.size,1)
        await db.user(b,q=>updatePrefs(q,b,{email_enabled:true}))
    })
    await db.service(q=>syncScoped(q,b,'fixture',auth))
    await db.service(q=>syncScoped(q,b,'fixture',auth))
    const providers=mockProviders()
    const options={providers,authorize:async(id,n)=>(await auth.batch(id,[n],'fixture')).length===1,sessionScoped:true}
    assert.equal(await tick(db,'jobs',options),false)
    assert.equal(await tick(db,'jobs',{...options,userId:b}),true)
    assert.equal(providers.sent.size,1)
    const feed=await db.user(b,q=>q('SELECT * FROM notifications'))
    assert(feed.length>=6)
    assert.equal((await auth.batch(b,feed,'fixture')).length,feed.length)
    assert.equal((await auth.batch(b,feed,null)).length,0)
    await sql('UPDATE messaging_service.conversation_participants SET is_active=false,left_at=now() WHERE user_id=$1',[b])
    assert.equal((await auth.batch(b,feed,'fixture')).length,feed.length-1)
    await sql('DELETE FROM group_service.group_members WHERE user_id=$1',[b])
    assert(!await offline(b,payment))
    assert.equal((await sql("SELECT 1 FROM group_service.notification_destinations WHERE envelope->>'event_type'='group.member_removed'")).rowCount,1)
    assert.equal((await auth.batch(b,feed,'fixture')).length,0)
    await tick(db,'jobs',{...options,userId:b})
    assert.equal(providers.sent.size,1)
    await sql('RESET search_path')
    await t.test('new membership cannot recover earlier offline rights',async()=>{
        await sql('INSERT INTO group_service.group_members(group_id,user_id) VALUES($1,$2)',[g,b])
        assert(!await offline(b,payment))
    })
    await t.test('suspended and deleted accounts cannot deliver previously queued offline work',async()=>{
        const {lifecycle}=await import('../src/service.js')
        const statuses=['SUSPENDED','DELETED']
        for(const [i,status] of statuses.entries()){
            await db.service(q=>lifecycle(q,{user_id:b,event_id:randomUUID(),account_version:i+1,
                occurred_at:new Date().toISOString(),status}))
            assert.equal((await db.service(q=>q("SELECT 1 FROM notification_delivery_jobs WHERE recipient_user_id=$1 AND status IN ('pending','leased')",[b]))).length,0)
        }
        const replay=await db.service(q=>lifecycle(q,{user_id:b,event_id:randomUUID(),account_version:3,
            occurred_at:new Date().toISOString(),status:'ACTIVE'}))
        assert(replay.stale)
    })
    const history=async()=>Promise.all(['public.account_lifecycle_deliveries','expense_service.expense_event_outbox',
        'payment_service.payment_event_outbox','payment_service.payment_transactions','expense_service.expense_settlements']
        .map(async table=>(await sql('SELECT to_jsonb(r) AS record FROM '+table+' r ORDER BY 1')).rows))
    const historical=await history()
    await runMigrations(c,'down')
    for(const [source,schema] of Object.entries(schemas)){
        await sql('SET search_path='+schema)
        assert.equal(await migrateProducer(c,source),false)
        const prior=(await sql('SELECT * FROM notification_destinations ORDER BY id')).rows
        assert(await migrateProducer(c,source,{rollback:true}))
        assert.equal(await migrateProducer(c,source,{rollback:true}),false)
        assert(await migrateProducer(c,source))
        assert.deepEqual((await sql('SELECT * FROM notification_destinations ORDER BY id')).rows,prior)
        assert((await sql('SELECT 1 FROM notification_destinations')).rowCount>0)
    }
    assert.deepEqual(await history(),historical)
})
