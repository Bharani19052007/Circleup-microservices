import grpc from '@grpc/grpc-js'
import {readFileSync} from 'node:fs'
import {Contract} from '../src/grpc.js'
import {isValidServiceKey} from '../src/utils/grpcUtils.js'
import {tick} from '../src/worker.js'
import {ALLOWED_SOURCES} from '../src/utils/errors.js'

// Run within a producer with its own service-scope transaction factory.
export function relay({source,key,caPath,transaction}){
    if(!ALLOWED_SOURCES.has(source)||!isValidServiceKey(key))throw Error('Invalid relay settings')
    const client=new Contract('notification-service:50058',grpc.credentials.createSsl(readFileSync(caPath)))
    const metadata=new grpc.Metadata()
    metadata.set('x-service-name',source)
    metadata.set('x-service-key',key)
    const send=(destination,event)=>new Promise((resolve,reject)=>{
        if(destination!=='notification-service'||event.source_service!==source)return reject(Error('Unexpected destination or source'))
        client.SubmitEvent(event,metadata,{deadline:Date.now()+5000},(err,ack)=>err?reject(err):resolve(ack))
    })
    return {
        lifecycle:source==='auth-user-service'?{
            name:'notification',
            send:event=>new Promise((resolve,reject)=>{
                const request={...event,account_version:String(event.account_version),
                    occurred_at:new Date(event.occurred_at).toISOString()}
                client.NotifyAccountLifecycle(request,metadata,{deadline:Date.now()+5000},
                    (err,ack)=>err?reject(err):resolve(ack))
            })
        }:undefined,
        drain:()=>tick({service:fn=>transaction(client=>fn(async(sql,args)=>(await client.query(sql,args)).rows))},
            'source',{send,destination:'notification-service'}),
        close:()=>client.close()
    }
}
