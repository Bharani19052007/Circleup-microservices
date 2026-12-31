import {fork} from 'node:child_process'
import {once} from 'node:events'
import {randomBytes,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import grpc from '@grpc/grpc-js'
import pg from 'pg'
import {Owner} from '../src/ownerContract.js'
import {schemas,owned} from '../producer/ownership.js'

const tables=['public.profiles','auth.users','group_service.group_members','group_service.group_invitations',
    'expense_service.expenses','expense_service.expense_settlements','payment_service.payment_requests',
    'payment_service.payment_transactions','messaging_service.messages','location_service.live_locations']

export async function restrictedOwners(t,sql,config,events,keys,capabilities){
    const clients=new Map(),path=process.env.CU_TEST_TLS
    if(config.host!=='127.0.0.1'||!/^cu1311_owners_\d+$/.test(config.database))throw Error('Fixture required')
    for(const [source,schema] of Object.entries(schemas)){
        const user='fixture_'+schema+'_'+process.pid
        const password=randomBytes(32).toString('hex')
        await sql("CREATE ROLE "+user+" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '"+password+"' IN ROLE notification_relay_"+schema)
        const login={...config,user,password}
        const hidden=randomUUID()
        await sql("INSERT INTO "+schema+".notification_destinations(source_service,event_id,destination,envelope) VALUES($1,$2,'local','{}'),('unknown',$2,'notification-service','{}')",[source,hidden])
        await t.test(source+' restricted login and source boundary',async()=>{
            const c=new pg.Client(login)
            await c.connect()
            try{
                assert.equal((await c.query('SELECT current_user')).rows[0].current_user,user)
                const e=events.find(x=>x.source_service===source&&x.event_type!=='group.invitation_received')
                const recipient=e.recipient_user_ids[0]||randomUUID()
                await c.query("SELECT set_config('app.current_user_id',$1,false)",[recipient])
                await c.query("SET app.service_scope='service'")
                for(const table of tables)await assert.rejects(c.query('SELECT * FROM '+table+' LIMIT 1'),{code:'42501'})
                for(const other of Object.values(schemas).filter(s=>s!==schema)){
                    await assert.rejects(c.query('SELECT envelope FROM '+other+'.notification_destinations'),{code:'42501'})
                }
                await assert.rejects(c.query('UPDATE '+schema+'.notification_destinations SET envelope=envelope'),{code:'42501'})
                assert.equal((await c.query('SELECT 1 FROM '+schema+'.notification_destinations WHERE event_id=$1',[hidden])).rowCount,0)
                assert.equal((await c.query('UPDATE '+schema+'.notification_destinations SET attempts=1 WHERE event_id=$1',[hidden])).rowCount,0)
                assert.equal((await c.query('UPDATE '+schema+'.notification_destinations SET attempts=attempts WHERE event_id=$1',[e.event_id])).rowCount,1)
                await assert.rejects(c.query('SELECT digest FROM '+schema+'.notification_decision_verifier'),{code:'42501'})
                assert.equal((await owned(c,source,recipient,[e.event_id])).length,0)
                c.decisionKey=randomBytes(32)
                assert.equal((await owned(c,source,recipient,[e.event_id])).length,0)
                c.decisionKey=capabilities[source]
                assert((await c.query('SELECT '+schema+'.notification_decision_ready($1) ok',[c.decisionKey])).rows[0].ok)
                assert.equal((await owned(c,source,recipient,[e.event_id])).length,1)
                assert.equal((await owned(c,source,randomUUID(),[e.event_id])).length,0)
                assert.equal((await owned(c,source,recipient,[randomUUID()])).length,0)
                assert.equal((await owned(c,source,recipient,Array(201).fill(e.event_id))).length,0)
                if(source==='payment-service'){
                    const stranger=randomUUID()
                    await c.query("SELECT set_config('app.current_user_id',$1,false)",[stranger])
                    assert.equal((await owned(c,source,stranger,[e.event_id])).length,0)
                }
            }finally{await c.end()}
        })
        if(!path||source==='location-service')continue
        const child=fork(new URL('./owner-process.mjs',import.meta.url),[],{execArgv:[],env:{SystemRoot:process.env.SystemRoot}})
        t.after(async()=>{
            if(child.connected){
                const exit=once(child,'exit')
                child.disconnect()
                await exit
            }
        })
        const key=randomBytes(32).toString('hex')
        const proof=Object.fromEntries(Object.entries(keys).filter(([s])=>s!=='location-service'&&
            (source==='group-service'||s===source)).map(([k,v])=>[k,v.toString('hex')]))
        const ready=new Promise((ok,fail)=>{
            child.once('message',ok)
            child.once('exit',()=>fail(Error('Fixture exited')))
        })
        child.send({source,login,key,proof,path,capability:capabilities[source].toString('hex')})
        const port=await ready
        const client=new Owner('127.0.0.1:'+port,grpc.credentials.createSsl(readFileSync(path+'/ca.pem')),
            {'grpc.ssl_target_name_override':'waterzooi.test.google.be'})
        t.after(()=>client.close())
        clients.set(source,{client,key})
    }
    if(!path)return null
    return (source,method,request,bearer=false)=>{
        const {client,key}=clients.get(source)
        const md=new grpc.Metadata()
        md.set('x-service-name','notification-service')
        md.set('x-service-key',key)
        if(bearer)md.set('authorization','forbidden')
        return new Promise((ok,fail)=>client[method](request,md,{deadline:Date.now()+3000},(err,out)=>err?fail(err):ok(out)))
    }
}
