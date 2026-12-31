// Only event/resource pairs emitted by reviewed capture scripts.
const purposes=new Map([
    ['group.invitation_received','invitation'],
    ['group.member_joined','group'],['group.member_removed','group'],['group.updated','group'],
    ['messaging.new_message','conversation'],
    ['expense.created','expense'],['expense.updated','expense'],
    ['expense.settlement_requested','settlement'],['expense.settlement_confirmed','settlement'],
    ...['requested','confirmed','failed','refunded'].map(kind=>['payment.'+kind,'payment_request'])
])
export function deliveryPurpose(source,event,resource){
    return purposes.has(event) && purposes.get(event)===resource && source===event.split('.')[0]+'-service'
}

// One decision per attempt. Never cache permission across retries or recipients.
export async function offlineAllowed(call,active,user_id,n,now=Date.now){
    const {event_id,group_id,resource_id,resource_type,event_type,source_service:source}=n
    // Location currently emits wildcard events without recipient consent evidence.
    if(!group_id || !deliveryPurpose(source,event_type,resource_type) || !await active(user_id))return false
    const request={user_id,event_id,group_id,resource_id,resource_type,event_type,source}
    const issuer=source==='group-service'?(event_type==='group.invitation_received'?'auth-user-service':null):source
    const deadline=now()+5000
    if(issuer){
        request.proof=await call(issuer,'AuthorizeDelivery',request)
        const expires=Number(request.proof?.expires)
        if(!Number.isSafeInteger(expires)||expires<=now()||expires>now()+5000)return false
    }
    const answer=await call('group-service','AuthorizeDelivery',request)
    if(answer?.allowed!==true || !await active(user_id))return false
    // Account validation can itself outlast the source proof.
    const finished=now()
    return finished<deadline && (!issuer||finished<Number(request.proof.expires))
}
