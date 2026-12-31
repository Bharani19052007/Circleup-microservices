// No bearer token or reusable membership assertion. Each MAC binds one recipient and event.
import {createHmac,timingSafeEqual} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {isValidUuid} from '../src/utils/errors.js'
import {extractSingleMetadataValue as single,timingSafeHexEquals} from '../src/utils/grpcUtils.js'
import {owned,contexts} from './ownership.js'
import {deliveryPurpose} from '../src/offlineDecision.mjs'

const issuers=['auth-user-service','expense-service','payment-service','messaging-service']
export function loadProofKeys(env,source){
    if(env.NOTIFICATION_OFFLINE_ENABLED!=='true'||source==='location-service')return null
    const names=source==='group-service'?issuers:[source]
    const keys={}
    for(const name of names){
        if(!issuers.includes(name))throw Error('Unknown issuer')
        const key=readFileSync(env.OFFLINE_PROOF_DIR+'/'+name+'.bin')
        if(key.length!==32||Object.values(keys).some(k=>k.equals(key)))throw Error('Invalid proof key')
        keys[name]=key
    }
    return keys
}
function mac(key,values){
    return createHmac('sha256',key).update(JSON.stringify(['notification-delivery-v1',...values])).digest('hex')
}
const binding=(r,m)=>[r.source,r.user_id,r.event_id,r.group_id,r.resource_id,r.event_type,r.resource_type,
    String(m.expires),m.occurred_at||'',m.membership_id||'']
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===64&&/^[a-f0-9]{64}$/.test(b)&&
    timingSafeEqual(Buffer.from(a),Buffer.from(b))
function matches(r,row){
    return row && ['event_id','resource_id','group_id','event_type','resource_type'].every(k=>r[k]===row[k])
}
export function validateDelivery(r){
    return [r.user_id,r.event_id,r.group_id,r.resource_id].every(isValidUuid) &&
        deliveryPurpose(r.source,r.event_type,r.resource_type)
}
export async function decide(client,source,r,keys,now=Date.now()){
    if(!validateDelivery(r))return {}
    const expires=String(now+5000)
    const invitation=r.source==='group-service' && r.event_type==='group.invitation_received'
    if(source==='auth-user-service' && invitation){
        // Requires a separately approved Auth-owned restricted projection.
        const {rows:[contact]}=await client.query('SELECT * FROM public.notification_verified_contacts($1,$2,$3)',[r.user_id,r.event_id,client.decisionKey])
        if(!contact)return {}
        const proof={expires}
        for(const kind of ['email','phone']){
            if(contact[kind])proof[kind+'_tag']=mac(keys[source],[...binding(r,proof),kind,contact[kind]])
        }
        return proof
    }
    if(source!=='group-service'){
        if(source!==r.source)return {}
        const [row]=await owned(client,source,r.user_id,[r.event_id])
        if(!matches(r,row))return {}
        const proof={expires,occurred_at:row.occurred_at,membership_id:row.membership_id||''}
        return {...proof,tag:mac(keys[source],binding(r,proof))}
    }
    if(r.source==='group-service' && !invitation){
        const [row]=await owned(client,source,r.user_id,[r.event_id])
        return {allowed:!!matches(r,row)}
    }
    const p=r.proof
    if(!p||!/^\d{13}$/.test(String(p.expires))||Number(p.expires)<=now||Number(p.expires)>now+5000)return {}
    if(invitation){
        const {rows:[invite]}=await client.query(`SELECT * FROM group_service.notification_invite($1,$2,$3,$4,$5)`,
            [r.event_id,r.resource_id,r.group_id,r.user_id,client.decisionKey])
        if(!invite||r.resource_type!=='invitation')return {}
        return {allowed:same(mac(keys['auth-user-service'],[...binding(r,p),invite.kind,invite.contact]),p[invite.kind+'_tag'])}
    }
    if(!same(mac(keys[r.source],binding(r,p)),p.tag))return {}
    const result=await contexts(client,r.user_id,[{event_id:r.event_id,group_id:r.group_id,
        occurred_at:p.occurred_at,membership_id:p.membership_id||null}])
    return {allowed:result.length===1}
}
export function deliveryHandler({source,key,transaction,proofKeys}){
    return async({metadata,request},done)=>{
        const fail=code=>done({code,details:'Delivery authorization denied'})
        if(single(metadata,'x-service-name')!=='notification-service'||
            !timingSafeHexEquals(single(metadata,'x-service-key'),key))return fail(16)
        if(!proofKeys || metadata.get('authorization').length)return fail(7)
        if(!validateDelivery(request))return fail(3)
        try{
            const result=await transaction(c=>decide(c,source,request,proofKeys),request.user_id)
            done(null,result)
        }catch{fail(13)}
    }
}
