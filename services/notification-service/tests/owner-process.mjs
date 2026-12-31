// Disposable loopback fixture only. No inherited service configuration.
import grpc from '@grpc/grpc-js'
import pg from 'pg'
import {readFileSync} from 'node:fs'
import {Owner} from '../src/ownerContract.js'
import {ownerHandlers} from '../producer/owner.js'
import {schemas} from '../producer/ownership.js'

process.once('message',async({source,login,key,proof,path,capability})=>{
    if(login.host!=='127.0.0.1'||!/^cu1311_owners_\d+$/.test(login.database)||
        !/^fixture_\w+$/.test(login.user)||!Object.hasOwn(schemas,source))throw Error('Invalid fixture')
    const pool=new pg.Pool(login)
    const server=new grpc.Server()
    const proofKeys=Object.fromEntries(Object.entries(proof).map(([k,v])=>[k,Buffer.from(v,'hex')]))
    async function transaction(fn,id){
        const c=await pool.connect()
        try{
            await c.query('BEGIN READ ONLY')
            await c.query("SELECT set_config('app.current_user_id',$1,true)",[id])
            return await fn({query:c.query.bind(c),decisionKey:Buffer.from(capability,'hex')})
        }finally{
            await c.query('ROLLBACK')
            c.release()
        }
    }
    server.addService(Owner.service,ownerHandlers({source,key,transaction,proofKeys}))
    const credentials=grpc.ServerCredentials.createSsl(null,[{
        private_key:readFileSync(path+'/server1.key'),cert_chain:readFileSync(path+'/server1.pem')
    }])
    const port=await new Promise((ok,fail)=>server.bindAsync('127.0.0.1:0',credentials,(err,p)=>err?fail(err):ok(p)))
    process.once('disconnect',async()=>{server.forceShutdown();await pool.end()})
    process.send(port)
})
