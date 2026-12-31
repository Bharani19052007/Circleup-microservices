import test from 'node:test'
import assert from 'node:assert/strict'
import grpc from '@grpc/grpc-js'
import {randomUUID} from 'node:crypto'
import {devNull} from 'node:os'
import {direction} from '../src/ownerContract.js'
const key='d'.repeat(64)
Object.assign(process.env,{
    DOTENV_CONFIG_PATH:devNull,SUPABASE_URL:'http://127.0.0.1:1',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    SUPABASE_PUBLISHABLE_KEY:'fixture',AUTH_SUPABASE_URL:'http://127.0.0.1:1',AUTH_SUPABASE_PUBLISHABLE_KEY:'fixture',
    MEDIA_SERVICE_GRPC_KEY:'e'.repeat(64),NOTIFICATION_TO_GROUP_GRPC_KEY:key,NOTIFICATION_TO_AUTH_GRPC_KEY:'f'.repeat(64)
})
function metadata(value){
    const md=new grpc.Metadata()
    md.set('x-service-name','notification-service')
    md.set('x-service-key',value)
    return md
}
test('Auth lifecycle destination is opt-in and only CheckUserStatus grants Notification access',async()=>{
    const {buildDefaultDestinations}=await import('../../auth-user-service/src/services/lifecycleOutbox.js')
    assert(!buildDefaultDestinations({}).some(d=>d.name==='notification'))
    const send=async()=>({accepted:true})
    assert.equal(buildDefaultDestinations({AUTH_LIFECYCLE_NOTIFICATION_ENABLED:'true'},{notification:send})
        .find(d=>d.name==='notification').send,send)
    const {withGroupServiceAuth,withGroupMediaOrMessagingServiceAuth}=await import('../../auth-user-service/src/grpc/grpc.auth.js')
    const call={metadata:metadata(process.env.NOTIFICATION_TO_AUTH_GRPC_KEY)}
    const wrap=guard=>new Promise(resolve=>guard((_,done)=>done(null,true))(call,err=>resolve(err?.code||0)))
    assert.equal(await wrap(withGroupMediaOrMessagingServiceAuth),0)
    assert.equal(await wrap(withGroupServiceAuth),7)
    call.metadata.add('x-service-name','notification-service')
    assert.equal(await wrap(withGroupMediaOrMessagingServiceAuth),16)
})
test('Group only accepts CheckMembership with a verified bearer',async()=>{
    const {createAuthenticateCall}=await import('../../group-service/src/grpc/grpc.auth.js')
    const user=randomUUID()
    const authenticate=createAuthenticateCall(process.env,{auth:{getUser:async token=>({data:{user:token==='fixture'?{id:user}:null}})}})
    const call={metadata:metadata(key),getPath:()=>'/circleup.group.v1.GroupService/CheckMembership'}
    await assert.rejects(authenticate(call),{code:16})
    call.metadata.set('authorization','Bearer fixture')
    assert.equal((await authenticate(call)).userId,user)
    await assert.rejects(authenticate({...call,getPath:()=>'/circleup.group.v1.GroupService/GetGroupRules'}),{code:7})
    assert.throws(()=>direction({NOTIFICATION_TO_GROUP_GRPC_KEY:key,GROUP_TO_NOTIFICATION_GRPC_KEY:key},'NOTIFICATION_TO_GROUP_GRPC_KEY'))
})
