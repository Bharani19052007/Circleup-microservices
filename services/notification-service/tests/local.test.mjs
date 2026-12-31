import test from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import grpc from '@grpc/grpc-js'
import {readFileSync,readdirSync} from 'node:fs'
import {once} from 'node:events'
import {fork} from 'node:child_process'
import {runMigrations} from '../src/config/migrate.js'
import {repository,validatePrefs} from '../src/repository.js'
import {app} from '../src/controller.js'
import {submit,quiet,lifecycle} from '../src/service.js'
import {mockProviders,adapters} from '../src/providers.js'
import {tick,claim,finish} from '../src/worker.js'
import {bind,Contract,handlers} from '../src/grpc.js'
import {enqueue} from '../producer/enqueue.js'
import {deviceVault} from '../src/vault.js'
import {randomBytes} from 'node:crypto'
const vault=deviceVault(randomBytes(32))
test('device encryption binds recipient and detects tampering',()=>{
    const [endpoint,,sealed_device]=vault.seal(a,'fixture',{auth:'test',p256dh:'test'})
    const row={endpoint,sealed_device,user_id:a}
    assert.equal(vault.open(row).endpoint,'fixture')
    assert.throws(()=>vault.open({...row,user_id:b}))
    sealed_device[29]^=1
    assert.throws(()=>vault.open(row))
    assert.throws(()=>deviceVault(Buffer.alloc(16)))
})

const uid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const a=uid(1),b=uid(2),group=uid(3)
const event={schema_version:'1.0',event_id:uid(4),source_service:'expense-service',event_type:'expense.created',
    group_id:group,actor_user_id:b,resource_type:'expense',resource_id:uid(5),recipient_user_ids:[a,b,a],occurred_at:new Date().toISOString()}
const env={EXPENSE_TO_NOTIFICATION_GRPC_KEY:'a'.repeat(64)}
test('preferences and midnight across time zones',()=>{
    const p={quiet_hours_enabled:true,quiet_hours_start:'22:00',quiet_hours_end:'07:00',timezone:'Asia/Kolkata'}
    validatePrefs(p)
    assert(quiet(p,new Date('2026-10-01T18:00Z')))
    assert(!quiet(p,new Date('2026-10-01T01:30Z')))
    assert.throws(()=>validatePrefs({timezone:'fiction'}))
    assert.throws(()=>validatePrefs({user_id:b}))
})
test('provider adapters omit private payload',async()=>{
    const calls=[]
    const transports=adapters({webPush:{sendNotification:(d,msg)=>calls.push(msg)},email:{sendMail:m=>calls.push(m.text)},resolveAddress:()=> 'test@example.invalid'})
    await transports.web_push(event,{})
    await transports.email(event)
    assert.equal(calls.length,2)
    assert(!JSON.stringify(calls).includes(group))
})
test('duplicate and reused directional keys denied',async()=>{
    assert.throws(()=>handlers({}, {...env,AUTH_TO_NOTIFICATION_GRPC_KEY:env.EXPENSE_TO_NOTIFICATION_GRPC_KEY}))
    const metadata=new grpc.Metadata()
    metadata.add('x-service-name','expense-service')
    metadata.add('x-service-name','expense-service')
    metadata.add('x-service-key',env.EXPENSE_TO_NOTIFICATION_GRPC_KEY)
    await handlers({},env).SubmitEvent({metadata,request:event},err=>assert.equal(err.code,16))
})
test('TLS loopback with public grpc-node fixtures',{skip:!process.env.CU_TEST_TLS},async t=>{
    const path=process.env.CU_TEST_TLS+'/'
    const {server,port}=await bind({service:fn=>fn(async()=>[{id:uid(8)}])},{...env,GRPC_PORT:'0',
        GRPC_TLS_CERT_PATH:path+'server1.pem',GRPC_TLS_KEY_PATH:path+'server1.key'})
    t.after(()=>server.forceShutdown())
    const client=new Contract('127.0.0.1:'+port,grpc.credentials.createSsl(readFileSync(path+'ca.pem')),{'grpc.ssl_target_name_override':'waterzooi.test.google.be'})
    t.after(()=>client.close())
    const call=(name,data,key)=>new Promise((resolve,reject)=>{
        const md=new grpc.Metadata()
        md.set('x-service-name','expense-service')
        if(key!=='missing')md.set('x-service-key',key||env.EXPENSE_TO_NOTIFICATION_GRPC_KEY)
        if(key==='duplicate'){
            md.set('x-service-key',env.EXPENSE_TO_NOTIFICATION_GRPC_KEY)
            md.add('x-service-key',env.EXPENSE_TO_NOTIFICATION_GRPC_KEY)
        }
        client[name](data,md,{deadline:Date.now()+4000},(err,out)=>err?reject(err):resolve(out))
    })
    assert((await call('SubmitEvent',event)).accepted)
    await assert.rejects(call('SubmitEvent',event,'invalid'),{code:16})
    await assert.rejects(call('SubmitEvent',event,'missing'),{code:16})
    await assert.rejects(call('SubmitEvent',event,'duplicate'),{code:16})
    await assert.rejects(call('SubmitEvent',event,'f'.repeat(64)),{code:16})
    await assert.rejects(call('SubmitEvent',{...event,source_service:'payment-service'}),{code:7})
    await assert.rejects(call('NotifyAccountLifecycle',{}),{code:7})
    const mismatch=new Contract('127.0.0.1:'+port,grpc.credentials.createSsl(readFileSync(path+'ca.pem')))
    t.after(()=>mismatch.close())
    await assert.rejects(new Promise((resolve,reject)=>mismatch.SubmitEvent(event,{deadline:Date.now()+2000},
        (err,out)=>err?reject(err):resolve(out))),err=>[14,4].includes(err.code))
    const untrusted=new Contract('127.0.0.1:'+port,grpc.credentials.createSsl(),
        {'grpc.ssl_target_name_override':'waterzooi.test.google.be'})
    t.after(()=>untrusted.close())
    const untrustedMetadata=new grpc.Metadata()
    untrustedMetadata.set('x-service-name','expense-service')
    untrustedMetadata.set('x-service-key',env.EXPENSE_TO_NOTIFICATION_GRPC_KEY)
    await assert.rejects(new Promise((resolve,reject)=>untrusted.SubmitEvent(event,untrustedMetadata,
        {deadline:Date.now()+2000},(err,out)=>err?reject(err):resolve(out))),err=>[14,4].includes(err.code))
})
test('disposable postgres',{skip:!process.env.CU_TEST_PORT},async t=>{
    const config={host:'127.0.0.1',port:Number(process.env.CU_TEST_PORT),database:'cu13_disposable',user:'postgres',password:'fixture-only'}
    const admin=new pg.Client(config)
    await admin.connect()
    t.after(()=>admin.end())
    assert.equal((await admin.query("SELECT to_regnamespace('notification_service') AS existing")).rows[0].existing,null)
    await t.test('failed Notification migration rolls back schema and history',async()=>{
        const client={query:(s,p)=>admin.query(s.includes('CREATE TABLE IF NOT EXISTS notification_service.notification_matches')?'SELECT 1/0':s,p)}
        await assert.rejects(runMigrations(client),{code:'22012'})
        assert.equal((await admin.query("SELECT to_regnamespace('notification_service') AS existing")).rows[0].existing,null)
    })
    await t.test('Notification parallel installers serialize, replay and reject drift',async()=>{
        const peer=new pg.Client(config)
        await peer.connect()
        try{
            const runs=await Promise.all([runMigrations(admin),runMigrations(peer)])
            assert.deepEqual(runs.map(x=>x.length).sort(),[0,4])
        }finally{await peer.end()}
        const table='notification_service.notification_migration_history'
        const {rows:[old]}=await admin.query('SELECT * FROM '+table+' ORDER BY version LIMIT 1')
        await admin.query("UPDATE "+table+" SET digest='mismatch' WHERE version=$1",[old.version])
        await assert.rejects(runMigrations(admin),/checksum mismatch/)
        await admin.query('UPDATE '+table+' SET digest=$1 WHERE version=$2',[old.digest,old.version])
        assert.deepEqual(await runMigrations(admin),[])
    })
    await t.test('Auth 007 preserves destinations and starts disabled',async()=>{
        await admin.query(`DO $$ BEGIN
          PERFORM pg_advisory_xact_lock(hashtextextended('circleup.test.roles',0));
          IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
          IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
          IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
          END $$;
          CREATE TABLE public.profiles(id uuid PRIMARY KEY,status text,suspended_at timestamptz)`)
        const folder=new URL('../../auth-user-service/migrations/',import.meta.url)
        for(const file of readdirSync(folder).filter(n=>/^00[3567]_.*sql$/.test(n)).sort()){
            await admin.query(readFileSync(new URL(file,folder),'utf8'))
        }
        assert.equal((await admin.query("SELECT enabled FROM account_lifecycle_destinations WHERE destination='notification'")).rows[0].enabled,false)
        await admin.query("INSERT INTO profiles VALUES($1,'active',null)",[a])
        await admin.query("UPDATE profiles SET status='suspended'")
        assert.equal((await admin.query("SELECT * FROM account_lifecycle_deliveries WHERE destination='notification'")).rowCount,0)
        const snapshot=async()=> (await admin.query("SELECT * FROM account_lifecycle_deliveries ORDER BY event_id,destination")).rows
        const before=await snapshot()
        assert(before.length>0)
        const migration=readFileSync(new URL('007_proposed_notification_lifecycle_destination.sql',folder),'utf8')
        await admin.query(migration)
        assert.deepEqual(await snapshot(),before)
        assert.deepEqual((await admin.query("SELECT enabled FROM account_lifecycle_destinations WHERE destination='notification'")).rows,[{enabled:false}])
    })
    await t.test('source triggers forward new references only',async()=>{
        for(const source of ['expense','payment']){
            const schema=source+'_service'
            const table=source+'_event_outbox'
            await admin.query('CREATE SCHEMA '+schema+'; SET search_path='+schema)
            await admin.query('CREATE TABLE '+table+'(id uuid,group_id uuid,event_type text,payload jsonb)')
            await admin.query('CREATE TABLE expense_participants(expense_id uuid,group_id uuid,user_id uuid,is_included boolean); CREATE TABLE payment_requests(id uuid,group_id uuid,payer_user_id uuid,recipient_user_id uuid)')
            await admin.query('INSERT INTO expense_participants VALUES($1,$2,$3,true)',[uid(5),group,a])
            await admin.query('INSERT INTO payment_requests VALUES($1,$2,$3,$4)',[uid(5),group,a,b])
            const insert=n=>admin.query('INSERT INTO '+table+' VALUES($1,$2,$3,$4)',[uid(n),group,source==='expense'?'expense.created':'payment.request_created',{expenseId:uid(5),paymentRequestId:uid(5),amountMinor:123}])
            await insert(40)
            for(const file of ['install',source])await admin.query(readFileSync(new URL('../producer/'+file+'.sql',import.meta.url),'utf8'))
            await admin.query('ALTER TABLE '+table+' ENABLE TRIGGER forward_new_'+source)
            await insert(41)
            const {rows}=await admin.query('SELECT envelope FROM notification_destinations')
            assert.equal(rows.length,1)
            assert.equal(rows[0].envelope.event_id,uid(41))
            assert(!JSON.stringify(rows).includes('amountMinor'))
            await admin.query('RESET search_path')
        }
    })
    const pools=[1,2].map(()=>new pg.Pool({...config,options:'-c role=notification_app'}))
    const [db,other]=pools.map(repository)
    t.after(()=>Promise.all(pools.map(p=>p.end())))
    const providers=mockProviders()
    let member=true
    const authorize=async(id,n)=>member && id===a && n.group_id===group
    const options={providers,authorize,vault}
    const urls=[]
    {
        const repo=db
        const server=app({db:repo,authenticate:async token=>({a,b})[token],authorize,interval:100,vault}).listen(0,'127.0.0.1')
        await once(server,'listening')
        urls.push('http://127.0.0.1:'+server.address().port+'/notifications')
        t.after(()=>{server.closeAllConnections();server.close()})
    }
    const replica=fork(new URL('./replica.mjs',import.meta.url),[],{execArgv:[],env:{
        SystemRoot:process.env.SystemRoot,CU_TEST_PORT:process.env.CU_TEST_PORT
    }})
    t.after(async()=>{
        if(replica.connected){
            const exit=once(replica,'exit')
            replica.disconnect()
            await exit
        }
    })
    const ready=once(replica,'message')
    replica.send({a,b,group})
    urls.push('http://127.0.0.1:'+(await ready)[0]+'/notifications')
    const request=(path='',user='a',method='GET',body,i=0)=>fetch(urls[i]+path,{method,
        headers:{authorization:'Bearer '+user,'content-type':'application/json'},body:JSON.stringify(body)})
    const read=async(...args)=>{const res=await request(...args);assert.equal(res.status,200);return res.json()}
    const stream=async i=>(await request('/stream','a','GET',undefined,i)).body.getReader()
    const snapshot=async reader=>{for(let i=0;i<20;i++){
        const chunk=new TextDecoder().decode((await reader.read()).value)
        if(chunk.startsWith('data:'))return JSON.parse(chunk.slice(5)).unread
    }throw Error('No update')}
    await t.test('transactional producer rollback and independent destination states',async()=>{
        await admin.query('CREATE SCHEMA producer; SET search_path=producer')
        await admin.query(readFileSync(new URL('../producer/install.sql',import.meta.url),'utf8'))
        await admin.query('BEGIN')
        await enqueue(admin,event)
        await admin.query('ROLLBACK')
        assert.equal((await admin.query('SELECT * FROM notification_destinations')).rowCount,0)
        await enqueue(admin,event,['local','notification-service'])
        const producer={service:fn=>fn(async(sql,args)=>(await admin.query(sql,args)).rows)}
        await tick(producer,'source',{destination:'notification-service',send:async()=>({accepted:true})})
        assert.equal((await admin.query("SELECT * FROM notification_destinations WHERE status='pending' AND destination='local'")).rowCount,1)
        assert.equal((await admin.query("SELECT * FROM notification_destinations WHERE status='pending'")).rowCount,1)
        let attempts=0
        for(let n=0;n<9;n++){
            await admin.query("UPDATE notification_destinations SET next_attempt_at=now() WHERE status='pending'")
            await tick(producer,'source',{send:async()=>{attempts++;throw Error('unavailable')}})
        }
        assert.equal(attempts,8)
        assert.equal((await admin.query("SELECT * FROM notification_destinations WHERE status='failed' AND lease_token IS NULL")).rowCount,1)
        await admin.query('RESET search_path')
    })
    let device
    await t.test('authenticated preferences and device isolation',async()=>{
        assert.equal((await request('','unknown')).status,401)
        const {category_prefs}=await read('/preferences')
        category_prefs.expenses.email=true
        await read('/preferences','a','PATCH',{email_enabled:true,push_enabled:true,category_prefs})
        device=(await read('/subscriptions','a','POST',{endpoint:'https://fcm.googleapis.com/test',keys:{auth:'a'.repeat(22),p256dh:'b'.repeat(87)}})).id
        assert.equal((await request('/subscriptions/'+device,'b','DELETE')).status,404)
    })
    await t.test('concurrent replay, authorization, multi-instance stream, read and reconnect',async()=>{
        const readers=await Promise.all([stream(0),stream(1)])
        assert.deepEqual(await Promise.all(readers.map(snapshot)),[0,0])
        const results=await Promise.all([db,other].map(r=>r.service(q=>submit(q,event))))
        assert.equal(results.filter(x=>x.duplicate).length,1)
        await tick(db,'events',options)
        assert.deepEqual(await Promise.all(readers.map(snapshot)),[1,1])
        await Promise.all(readers.map(r=>r.cancel()))
        const {items}=await read()
        assert.equal(items.length,1)
        assert.equal((await read('','b')).items.length,0)
        assert.equal((await db.user(b,q=>q('SELECT * FROM notifications'))).length,0)
        assert.equal((await request('/'+items[0].id+'/read','b','POST')).status,404)
        member=false
        assert.equal((await read()).unread,0)
        member=true
        await read('/'+items[0].id+'/read','a','POST')
        const reconnect=await stream(1)
        assert.equal(await snapshot(reconnect),0)
        await reconnect.cancel()
    })
    await t.test('expired leases, retry, mock email and push',async()=>{
        const old=await db.service(q=>claim(q,'jobs'))
        await admin.query("UPDATE notification_service.notification_delivery_jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1",[old.id])
        await assert.rejects(db.service(q=>finish(q,'jobs',old,'sent')))
        const fail=()=>{throw Error('offline')}
        await tick(db,'jobs',{authorize,providers:{email:fail,web_push:fail}})
        assert.equal((await db.service(q=>q("SELECT * FROM notification_delivery_jobs WHERE status='pending' AND next_attempt_at>now()"))).length,1)
        await admin.query('UPDATE notification_service.notification_delivery_jobs SET next_attempt_at=now()')
        await tick(other,'jobs',options)
        await tick(db,'jobs',options)
        assert.equal(providers.sent.size,2)
    })
    await t.test('mute, schedule, cross-group exclusion and malformed events',async()=>{
        await read('/preferences','a','PATCH',{muted_groups:{[group]:true}})
        for(const [n,g] of [[10,group],[11,uid(98)]]){
            await db.service(q=>submit(q,{...event,event_id:uid(n),group_id:g}))
            await tick(db,'events',options)
        }
        await db.service(q=>submit(q,{...event,event_id:uid(12),scheduled_for:'2099-01-01T00:00:00Z'}))
        assert.equal(await tick(db,'events',options),false)
        assert.equal((await read()).items.length,1)
        await assert.rejects(db.service(q=>submit(q,{...event,event_type:'payment.failed'})))
    })
    await t.test('worker crash before commit recovers and fences stale owner',async()=>{
        await db.service(q=>submit(q,{...event,event_id:uid(16)}))
        const old=await db.service(q=>claim(q,'events'))
        assert.equal(await other.service(q=>claim(q,'events')),undefined)
        await admin.query("UPDATE notification_service.notification_inbox_events SET lease_expires_at=now() WHERE id=$1",[old.id])
        const current=await other.service(q=>claim(q,'events'))
        assert.equal(current.id,old.id)
        assert.notEqual(current.lease_token,old.lease_token)
        await assert.rejects(db.service(q=>finish(q,'events',old,'processed')))
        await other.service(q=>finish(q,'events',current,'suppressed'))
    })
    await t.test('pagination, read-all, archive, terminal failure and retention',async()=>{
        await read('/preferences','a','PATCH',{muted_groups:{}})
        await db.service(q=>submit(q,{...event,event_id:uid(15)}))
        await tick(db,'events',options)
        const first=await read('?limit=1')
        const second=await read('?limit=1&cursor='+first.next)
        assert.notEqual(first.items[0].id,second.items[0].id)
        const fail=()=>{throw Object.assign(Error('terminal'),{permanent:true})}
        await tick(db,'jobs',{authorize,vault,providers:{web_push:fail,email:fail}})
        assert.equal((await db.service(q=>q("SELECT * FROM notification_delivery_jobs WHERE status='failed'"))).length,1)
        await read('/read-all','a','POST')
        assert.equal((await read('/unread')).unread,0)
        await read('/'+first.items[0].id+'/archive','a','POST')
        assert.equal((await read()).items.length,1)
        await admin.query("UPDATE notification_service.notifications SET expires_at=now() WHERE is_archived")
        assert.equal((await db.service(q=>q("SELECT prune_expired_notifications(10) AS total")))[0].total,1)
    })
    await t.test('suspend, restore, delete and prevent resurrection',async()=>{
        const change=(status,n)=>db.service(q=>lifecycle(q,{event_id:uid(20+n),user_id:a,status,account_version:n,occurred_at:event.occurred_at}))
        await change('SUSPENDED',1)
        assert.equal((await request()).status,403)
        await change('ACTIVE',2)
        assert.equal((await request()).status,200)
        await change('DELETED',3)
        assert((await change('ACTIVE',4)).stale)
        assert.equal((await request()).status,403)
        assert.equal((await db.service(q=>q("SELECT * FROM push_subscriptions WHERE status='active'"))).length,0)
    })
    await runMigrations(admin,'down')
    assert.equal((await admin.query("SELECT to_regnamespace('notification_service') AS existing")).rows[0].existing,null)
})
