import pg from 'pg'
import {randomUUID} from 'node:crypto'
import {fork} from 'node:child_process'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {runMigrations} from '../src/config/migrate.js'
import {repository} from '../src/repository.js'
import {app} from '../src/controller.js'
import {resolveBatch} from '../src/resolve.js'
if(!process.env.CU_TEST_PORT)throw Error('Disposable fixture port required')
const config={database:'cu13_disposable',host:'127.0.0.1',port:Number(process.env.CU_TEST_PORT),user:'postgres',password:'fixture-only'}
if(process.send){
    process.once('message',({database,users})=>{
        const pool=new pg.Pool({...config,database,options:'-c role=notification_app'})
        const authorize=async()=>false
        authorize.batch=async(id,rows,token)=>{
            const refs=new Map(rows.map(r=>[r.event_id,r]))
            return resolveBatch(async(_,method,q)=>method==='Resolve'?q.event_ids.map(k=>refs.get(k)):q.items,
                async()=>true,id,rows,token)
        }
        const server=app({db:repository(pool),authorize,authenticate:async id=>users.includes(id)?id:null})
            .listen(0,'127.0.0.1',()=>process.send(server.address().port))
        process.once('disconnect',async()=>{server.closeAllConnections();server.close();await pool.end()})
    })
}else{
    const database='cu1311_bench_'+process.pid
    const root=new pg.Client(config)
    await root.connect()
    await root.query('CREATE DATABASE '+database)
    await root.end()
    const c=new pg.Client({...config,database})
    await c.connect()
    const workers=[],readers=[]
    try{
        await runMigrations(c)
        const users=Array.from({length:16},()=>randomUUID()), size=1000
        await c.query(`INSERT INTO notification_service.notifications(recipient_user_id,event_id,source_service,event_type,
            category,group_id,resource_type,resource_id,title,body_preview,lock_screen_title,lock_screen_body,deep_link_path,dedupe_key)
            SELECT id,gen_random_uuid(),'expense-service','expense.created','expenses',$2,'expense',gen_random_uuid(),
            'Update','Open app','CircleUp','Update','/app','item:'||n FROM unnest($1::uuid[]) id,generate_series(1,$3) n`,
            [users,randomUUID(),size])
        await c.query('ANALYZE notification_service.notifications')
        const plan=await c.query(`EXPLAIN SELECT id FROM notification_service.notifications WHERE recipient_user_id=$1
            AND NOT is_archived AND expires_at>now() ORDER BY created_at DESC,id DESC LIMIT 25`,[users[0]])
        console.log(plan.rows.map(r=>r['QUERY PLAN']).join(' '))
        const ports=await Promise.all([0,1].map(async()=>{
            const child=fork(new URL(import.meta.url),[],{execArgv:[],env:{SystemRoot:process.env.SystemRoot,CU_TEST_PORT:process.env.CU_TEST_PORT}})
            workers.push(child)
            const port=once(child,'message')
            child.send({database,users})
            return (await port)[0]
        }))
        async function snapshot(reader){
            for(let i=0;i<6;i++){
                const frame=new TextDecoder().decode((await reader.read()).value)
                if(frame.startsWith('data: '))return JSON.parse(frame.slice(6)).unread
            }
            throw Error('No revision')
        }
        async function batch(name,fn){
            const samples=await Promise.all(users.map(async(id,i)=>{
                const start=performance.now()
                await fn(id,i)
                return Math.round(performance.now()-start)
            }))
            samples.sort((a,b)=>a-b)
            console.log(name,'ms p50',samples[7],'p95',samples[15])
        }
        const url=i=>'http://127.0.0.1:'+ports[i%2]+'/notifications'
        const options=id=>({headers:{authorization:'Bearer '+id},signal:AbortSignal.timeout(30000)})
        await batch('connect',async(id,i)=>{
            readers[i]=(await fetch(url(i)+'/stream',options(id))).body.getReader()
            assert.equal(await snapshot(readers[i]),size)
        })
        await batch('list',async(id,i)=>assert.equal((await (await fetch(url(i),options(id))).json()).items.length,25))
        await batch('read-all to SSE',async(id,i)=>{
            const res=await fetch(url(i+1)+'/read-all',{...options(id),method:'POST'})
            assert.equal((await res.json()).updated,size)
            assert.equal(await snapshot(readers[i]),0)
        })
        await batch('reconnect',async(id,i)=>{
            await readers[i].cancel()
            readers[i]=(await fetch(url(i+1)+'/stream',options(id))).body.getReader()
            assert.equal(await snapshot(readers[i]),0)
        })
    }finally{
        for(const reader of readers)await reader?.cancel().catch(()=>{})
        workers.forEach(w=>w.disconnect())
        await c.end()
    }
}
