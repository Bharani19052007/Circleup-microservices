import grpc from '@grpc/grpc-js'
import {readFileSync} from 'node:fs'
import {Owner,direction,prefix} from '../src/ownerContract.js'
import {extractSingleMetadataValue as single,timingSafeHexEquals} from '../src/utils/grpcUtils.js'
import {isValidUuid} from '../src/utils/errors.js'
import {owned,contexts,schemas} from './ownership.js'
import {deliveryHandler,loadProofKeys} from './offline.js'

export function ownerHandlers({source,key,transaction,verify,proofKeys}){
    if(!Object.hasOwn(schemas,source))throw Error('Unknown source')
    function handle(context){
        return async({metadata,request},done)=>{
            const reject=code=>done({code,details:'Access denied'})
            if(single(metadata,'x-service-name')!=='notification-service' ||
                !timingSafeHexEquals(single(metadata,'x-service-key'),key))return reject(16)
            if(context && source!=='group-service')return reject(7)
            const id=request.user_id,list=context?request.items:request.event_ids
            if(!isValidUuid(id)||!Array.isArray(list)||!list.length||list.length>200||
                list.some(x=>context?(!isValidUuid(x.event_id)||!isValidUuid(x.group_id)||
                    !Number.isFinite(Date.parse(x.occurred_at))||(x.membership_id&&!isValidUuid(x.membership_id))):!isValidUuid(x)))return reject(3)
            try{
                let identity
                if(source==='group-service'){
                    const token=/^Bearer ([^,\s]+)$/.exec(single(metadata,'authorization'))?.[1]
                    if(!token)return reject(16)
                    identity=await verify(token)
                    if(identity?.id!==id)return reject(7)
                }
                const allowed=await transaction(c=>context?
                    contexts(c,id,list.map(x=>({...x,membership_id:x.membership_id||null}))):
                    owned(c,source,id,list,identity),id)
                done(null,{allowed})
            }catch{done({code:13,details:'Internal server error'})}
        }
    }
    return {Resolve:handle(false),CheckContext:handle(true),
        AuthorizeDelivery:deliveryHandler({source,key,transaction,proofKeys})}
}
export async function serveOwner(env,options){
    const server=new grpc.Server({'grpc.max_receive_message_length':65536})
    const key=direction(env,'NOTIFICATION_TO_'+prefix(options.source)+'_GRPC_KEY')
    server.addService(Owner.service,ownerHandlers({...options,key,proofKeys:loadProofKeys(env,options.source)}))
    const creds=grpc.ServerCredentials.createSsl(null,[{
        private_key:readFileSync(env.GRPC_TLS_KEY_PATH),cert_chain:readFileSync(env.GRPC_TLS_CERT_PATH)
    }],false)
    await new Promise((ok,fail)=>server.bindAsync((env.OWNER_BIND_HOST||'127.0.0.1')+':50158',creds,
        err=>err?fail(err):ok()))
    return server
}
