import grpc from '@grpc/grpc-js'
import {readFileSync} from 'node:fs'
import {Owner,prefix,direction} from './ownerContract.js'
import {ALLOWED_SOURCES} from './utils/errors.js'

export function ownerClient(env){
    const clients=new Map()
    return async(source,method,request,token)=>{
        if(!ALLOWED_SOURCES.has(source))throw Error('Unknown owner')
        const name=prefix(source)
        const key=direction(env,'NOTIFICATION_TO_'+name+'_GRPC_KEY')
        if(!clients.has(source)){
            const host=env[name+'_OWNER_HOST']||source
            clients.set(source,new Owner(host+':50158',grpc.credentials.createSsl(readFileSync(env.NOTIFICATION_GRPC_CA_PATH))))
        }
        const md=new grpc.Metadata()
        md.set('x-service-name','notification-service')
        md.set('x-service-key',key)
        if(source==='group-service' && token)md.set('authorization','Bearer '+token)
        return new Promise((ok,fail)=>clients.get(source)[method](request,md,{deadline:Date.now()+3000},
            (err,result)=>err?fail(err):ok(method==='AuthorizeDelivery'?result:result.allowed)))
    }
}
export {offlineAllowed} from './offlineDecision.mjs'
// Cache only within one request or one SSE poll. A later poll checks current permissions again.
export async function resolveBatch(call,member,id,rows,token){
    const allowed=new Set(),memberships=new Map()
    for(const [source,items] of Object.entries(Object.groupBy(rows,n=>n.source_service))){
        for(let i=0;i<items.length;i+=200){
            const part=items.slice(i,i+200)
            const matches=await call(source,'Resolve',{user_id:id,event_ids:part.map(n=>n.event_id)},token)
            const byId=new Map(matches.map(m=>[m.event_id,m]))
            const scoped=[]
            for(const n of part){
                const m=byId.get(n.event_id)
                if(!m||m.resource_id!==n.resource_id||m.event_type!==n.event_type||
                    m.resource_type!==n.resource_type||(m.group_id||null)!==(n.group_id||null))continue
                if(!n.group_id || n.event_type==='group.invitation_received'){
                    if(source!=='group-service'||token)allowed.add(n)
                    continue
                }
                if(!token)continue
                if(!memberships.has(n.group_id))memberships.set(n.group_id,await member(id,n.group_id,token))
                if(memberships.get(n.group_id))scoped.push({n,m})
            }
            if(!scoped.length)continue
            const result=await call('group-service','CheckContext',{user_id:id,items:scoped.map(({m})=>m)},token)
            const ids=new Set(result.map(r=>r.event_id))
            for(const {n} of scoped)if(ids.has(n.event_id))allowed.add(n)
        }
    }
    return rows.filter(n=>allowed.has(n))
}
