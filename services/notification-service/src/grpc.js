import grpc from '@grpc/grpc-js'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {ALLOWED_SOURCES,AppError} from './utils/errors.js'
import {loadProtoFile,extractSingleMetadataValue as single,timingSafeHexEquals,isValidServiceKey} from './utils/grpcUtils.js'
import {submit,lifecycle} from './service.js'

export const Contract=loadProtoFile(fileURLToPath(new URL('./proto/notification.proto',import.meta.url))).circleup.notification.v1.NotificationService
export function handlers(db,env){
    const keys=new Map()
    const used=new Set()
    for(const source of ALLOWED_SOURCES){
        const prefix=source.replace(/(-user)?-service$/,'').replaceAll('-','_').toUpperCase()
        const key=env[prefix+'_TO_NOTIFICATION_GRPC_KEY']
        if(!key)continue
        if(!isValidServiceKey(key)||used.has(key.trim().toLowerCase()))throw Error('Invalid directional key configuration')
        keys.set(source,key)
        used.add(key.trim().toLowerCase())
    }
    for(const [name,k] of Object.entries(env)){
        if(!/^NOTIFICATION_TO_[A-Z_]+_GRPC_KEY$/.test(name))continue
        if(!k)continue
        if(!isValidServiceKey(k)||used.has(k.trim().toLowerCase()))throw Error('Invalid outbound key')
        used.add(k.trim().toLowerCase())
    }
    const guard=fn=>async({metadata,request},done)=>{
        const name=single(metadata,'x-service-name')
        const fail=code=>done({code,details:'Request rejected'})
        if(!timingSafeHexEquals(keys.get(name),single(metadata,'x-service-key')))return fail(16)
        if(!fn || (fn===submit?name!==request.source_service:
            name!=='auth-user-service'||env.NOTIFICATION_LIFECYCLE_ENABLED!=='true'))return fail(7)
        try{done(null,await db.service(q=>fn(q,request)))}
        catch(e){done({code:e instanceof AppError?3:13,details:e instanceof AppError?'Invalid request':'Internal server error'})}
    }
    return {SubmitEvent:guard(submit),NotifyAccountLifecycle:guard(lifecycle),GetUserNotificationSummary:guard(null)}
}
export async function bind(db,env){
    const server=new grpc.Server({'grpc.max_receive_message_length':32768})
    server.addService(Contract.service,handlers(db,env))
    const credentials=grpc.ServerCredentials.createSsl(null,[{private_key:readFileSync(env.GRPC_TLS_KEY_PATH),
        cert_chain:readFileSync(env.GRPC_TLS_CERT_PATH)}],false)
    const port=await new Promise((resolve,reject)=>server.bindAsync((env.GRPC_HOST||'127.0.0.1')+':'+(env.GRPC_PORT||50058),
        credentials,(err,p)=>err?reject(err):resolve(p)))
    return {server,port}
}
