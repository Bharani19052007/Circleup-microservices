import {fileURLToPath} from 'node:url'
import grpc from '@grpc/grpc-js'
import {ownerClient,resolveBatch,offlineAllowed} from './resolve.js'
import {loadProtoFile,createTlsClientConfig,validateOutboundPeerKeys} from './utils/grpcUtils.js'

// The resource owner must verify current visibility, membership and applicable
// sharing consent. A membership alone does not authorize a payment or DM.
export function authority(env,resolve){
    const {outAuth,outGroup}=validateOutboundPeerKeys(env)
    function peer(name,Service,key){
        const {address,credentials}=createTlsClientConfig({host:env[name+'_GRPC_HOST'],port:env[name+'_GRPC_PORT'],
            caPath:env[name+'_GRPC_CA_PATH'],nodeEnv:env.NODE_ENV})
        const client=new Service(address,credentials)
        return (method,request,token)=>new Promise((ok,fail)=>{
            const md=new grpc.Metadata()
            md.set('x-service-name','notification-service')
            md.set('x-service-key',key)
            if(token)md.set('authorization','Bearer '+token)
            client[method](request,md,{deadline:Date.now()+2000},(err,result)=>err?fail(err):ok(result))
        })
    }
    const proto=name=>loadProtoFile(fileURLToPath(new URL('./proto/'+name+'.proto',import.meta.url))).circleup[name].v1
    const auth=peer('AUTH',proto('auth').AuthService,outAuth)
    const group=peer('GROUP',proto('group').GroupService,outGroup)
    async function active(id){
        const status=await auth('CheckUserStatus',{user_id:id})
        return status.exists && status.active
    }
    const call=resolve?null:ownerClient(env)
    const member=async(id,group_id,token)=>(await group('CheckMembership',{user_id:id,group_id},token)).is_member
    async function authorize(id,n,token){
        if(!token && n.group_id && authorize.offline)return offlineAllowed(call,active,id,n)
        if(!await active(id))return false
        if(!resolve)return (await resolveBatch(call,member,id,[n],token)).length===1
        const decision=await resolve({user_id:id,source_service:n.source_service,event_id:n.event_id,
            event_type:n.event_type,resource_type:n.resource_type,resource_id:n.resource_id,group_id:n.group_id})
        if(decision?.allowed!==true || decision.user_id!==id || decision.resource_id!==n.resource_id)return false
        if(!n.group_id || n.event_type==='group.invitation_received')return true
        if(decision.group_id!==n.group_id || decision.current_member!==true)return false
        if(!token)return false
        return (await group('CheckMembership',{user_id:id,group_id:n.group_id},token)).is_member
    }
    authorize.offline=!resolve && env.NOTIFICATION_OFFLINE_ENABLED==='true'
    authorize.batch=async(id,rows,token)=>{
        if(!resolve)return resolveBatch(call,member,id,rows,token)
        const allowed=[]
        for(const row of rows)if(await authorize(id,row,token))allowed.push(row)
        return allowed
    }
    return {active,authorize}
}
