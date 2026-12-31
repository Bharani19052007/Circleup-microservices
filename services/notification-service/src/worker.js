import {materialize,enabled,quiet,lockAccount} from './service.js'
import {preferences,revoke} from './repository.js'

const queues={
    events:['notification_inbox_events','processing_status','scheduled_for<=now()'],
    jobs:['notification_delivery_jobs','status','true'],
    source:['notification_destinations','status','true']
}
// Only static queue identifiers enter SQL. The source runner gets its own producer transaction.
export async function claim(q,kind,options={}){
    const [table,status,due]=queues[kind]
    const scoped=kind==='jobs' && (options.sessionScoped||options.authorize?.offline)
    const sessionFilter=options.authorize?.offline?
        "((n.source_service<>'location-service' AND $1::uuid IS NULL) OR (n.source_service='location-service' AND n.recipient_user_id=$1))":
        "((n.group_id IS NULL AND $1::uuid IS NULL) OR (n.group_id IS NOT NULL AND n.recipient_user_id=$1))"
    const filter=kind==='source' && options.destination?" AND destination=$1":scoped?` AND EXISTS(SELECT 1 FROM notifications n WHERE n.id=notification_id AND
        ${sessionFilter})`:''
    return (await q(`WITH picked AS (
        SELECT id FROM ${table} WHERE ${due} ${filter} AND
        ((${status}='pending' AND next_attempt_at<=now()) OR (${status}='leased' AND lease_expires_at<=now()))
        ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE ${table} t SET ${status}=CASE WHEN attempts>=max_attempts THEN 'failed' ELSE 'leased' END,
        attempts=least(attempts+1,max_attempts),
        lease_token=CASE WHEN attempts<max_attempts THEN gen_random_uuid() END,
        lease_expires_at=CASE WHEN attempts<max_attempts THEN now()+interval '30 seconds' END
        FROM picked WHERE t.id=picked.id RETURNING t.*`,scoped?[options.userId||null]:
        kind==='source' && options.destination?[options.destination]:[]))[0]
}
export async function finish(q,kind,row,result,delay=0){
    const [table,status]=queues[kind]
    const retry=result==='retry'
    const next=retry?(row.attempts>=row.max_attempts?'failed':'pending'):result
    const seconds=retry?Math.min(900,2**row.attempts)+Math.random():delay
    const extra=kind==='jobs'?",sent_at=CASE WHEN $3='sent' THEN now() END":''
    const updated=await q(`UPDATE ${table} SET ${status}=$3,lease_token=NULL,lease_expires_at=NULL,
        next_attempt_at=now()+make_interval(secs=>$4),attempts=attempts-$5 ${extra}
        WHERE id=$1 AND lease_token=$2 AND ${status}='leased' AND lease_expires_at>clock_timestamp() RETURNING id`,
        [row.id,row.lease_token,next,seconds,delay?1:0])
    if(!updated.length)throw new Error('Lease expired')
}
async function deliver(q,row,{authorize,providers,vault}){
    const id=row.recipient_user_id
    const state=await lockAccount(q,id)
    const [n]=await q(`SELECT n.*,t.bypass_quiet_hours FROM notifications n JOIN notification_templates t USING(event_type)
        WHERE n.id=$1 AND recipient_user_id=$2 AND NOT is_archived AND expires_at>now()`,[row.notification_id,id])
    if(!n || (state && state.status!=='ACTIVE') || !await authorize(id,n))return 'suppressed'
    // Serialize preference changes with the final decision and provider attempt.
    const p=await preferences(q,id,true)
    if(!enabled(p,n,row.channel))return 'suppressed'
    if(!n.bypass_quiet_hours && quiet(p))return 'pending'
    let device
    if(row.channel==='web_push'){
        device=(await q("SELECT * FROM push_subscriptions WHERE id=$1 AND user_id=$2 AND status='active' FOR UPDATE",[row.subscription_id,id]))[0]
        if(!device)return 'suppressed'
    }
    try{
        if(authorize.offline && n.group_id && !await authorize(id,n))return 'suppressed'
        await providers[row.channel](row,device?vault.open(device):undefined)
        return 'sent'
    }catch(error){
        if(device && [404,410].includes(error.statusCode)){
            await revoke(q,id,device.id)
            return 'failed'
        }
        if(error.permanent)return 'failed'
        throw error
    }
}
// Match one candidate at a time. Wildcard events are limited to recipients who opted
// into an external channel. All owner checks are repeated at actual dispatch.
export async function matchOffline(db,authorize){
    if(!authorize.offline)return false
    return db.service(async q=>{
        const [e]=await q(`SELECT e.*,u.user_id FROM notification_inbox_events e
          JOIN notification_templates t USING(event_type)
          CROSS JOIN LATERAL (
            SELECT unnest(e.recipient_user_ids) AS user_id
            UNION ALL SELECT user_id FROM notification_preferences
              WHERE cardinality(e.recipient_user_ids)=0 AND (email_enabled OR push_enabled)
          ) u
          WHERE e.group_id IS NOT NULL AND e.processing_status='processed' AND e.source_service<>'location-service'
            AND e.scheduled_for+make_interval(days=>t.retention_days)>now()
            AND NOT EXISTS(SELECT FROM notification_matches m WHERE m.user_id=u.user_id AND m.inbox_id=e.id)
          ORDER BY e.scheduled_for,e.id LIMIT 1 FOR UPDATE OF e SKIP LOCKED`)
        if(!e)return false
        await materialize(q,{...e,recipient_user_ids:[e.user_id]},authorize)
        await q('INSERT INTO notification_matches(user_id,inbox_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[e.user_id,e.id])
        return true
    })
}
export async function tick(db,kind,options){
    const row=await db.service(q=>claim(q,kind,options))
    if(!row?.lease_token)return false
    try{
        await db.service(async q=>{
            const [table,status]=queues[kind]
            const locked=await q(`SELECT id FROM ${table} WHERE id=$1 AND lease_token=$2 AND ${status}='leased'
                AND lease_expires_at>clock_timestamp() FOR UPDATE`,[row.id,row.lease_token])
            if(!locked.length)return
            let result='processed'
            if(kind==='events'){
                if(!options.sessionScoped||!row.group_id)await materialize(q,row,options.authorize)
            }
            else if(kind==='source'){
                const ack=await options.send(row.destination,row.envelope)
                if(!ack?.accepted)throw new Error('No acknowledgement')
                result='sent'
            }else result=await deliver(q,row,options)
            await finish(q,kind,row,result,result==='pending'?60:0)
        })
    }catch{
        await db.service(q=>finish(q,kind,row,'retry'))
    }
    return true
}
