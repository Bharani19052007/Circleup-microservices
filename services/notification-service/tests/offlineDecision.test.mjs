import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {offlineAllowed} from '../src/offlineDecision.mjs'

const user=randomUUID()
const event={source_service:'expense-service',event_id:randomUUID(),group_id:randomUUID(),
    resource_id:randomUUID(),resource_type:'expense',event_type:'expense.created'}
function fixture(n=event){
    const state={time:1000,member:true,current:true,eligible:true,account:'active',calls:[]}
    async function call(service,method,request,...extra){
        assert.equal(extra.length,0)
        assert.equal(method,'AuthorizeDelivery')
        assert.equal(request.user_id,user)
        assert.equal(request.event_id,n.event_id)
        assert.equal('authorization' in request,false)
        state.calls.push(service)
        if(service==='group-service')return {allowed:state.member&&state.current}
        return state.eligible?{expires:'6000'}:{}
    }
    state.check=(active=async()=>state.account==='active')=>offlineAllowed(call,active,user,n,()=>state.time)
    return state
}
test('offline attempt needs source and group without a bearer',async()=>{
    const s=fixture()
    assert.equal(await s.check(),true)
    assert.deepEqual(s.calls,['expense-service','group-service'])
})
for(const key of ['member','current','eligible'])test('duplicate attempt rechecks '+key,async()=>{
    const s=fixture()
    assert.equal(await s.check(),true)
    s[key]=false
    assert.equal(await s.check(),false)
})
for(const account of ['suspended','deleted'])test('deny '+account+' before and during authorization',async()=>{
    const s=fixture()
    s.account=account
    assert.equal(await s.check(),false)
    assert.equal(s.calls.length,0)
    let checks=0
    assert.equal(await s.check(async()=>++checks===1),false)
})
test('proof expires during final status lookup',async()=>{
    const s=fixture()
    assert.equal(await s.check(async()=>{if(s.calls.length)s.time=6000;return true}),false)
})
test('invitation needs verified contact proof and Group decision',async()=>{
    const s=fixture({...event,source_service:'group-service',event_type:'group.invitation_received',resource_type:'invitation'})
    assert.equal(await s.check(),true)
    assert.deepEqual(s.calls,['auth-user-service','group-service'])
    s.eligible=false
    assert.equal(await s.check(),false)
})
test('wildcard location stays session only',async()=>{
    assert.equal(await fixture({...event,source_service:'location-service',event_type:'location.pin_created',resource_type:'location_pins'}).check(),false)
})
test('unknown purposes, mismatched owners and wrong resource types never reach owners',async()=>{
    for(const patch of [{event_type:'expense.lookup'},{source_service:'payment-service'},{resource_type:'account'}]){
        const s=fixture({...event,...patch})
        assert.equal(await s.check(),false)
        assert.deepEqual(s.calls,[])
    }
})
