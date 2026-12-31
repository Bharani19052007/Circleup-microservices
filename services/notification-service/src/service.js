import {check,preferences,revoke} from './repository.js'
import {normalizeUuid as uuid, ALLOWED_SOURCES} from './utils/errors.js'

function timestamp(value){
    check(typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value)))
    return value
}
export async function submit(q,e){
    const {source_service:source,event_type:type,recipient_user_ids:ids}=e
    check(ALLOWED_SOURCES.has(source) && typeof type==='string' && type.split('.')[0]===source.split('-')[0] && e.schema_version==='1.0')
    check(Array.isArray(ids) && (ids.length>0||['group.invitation_received','location.pin_created','location.sharing_started'].includes(type))
        && ids.length<=200 && (!e.payload_json || e.payload_json==='{}'))
    check(/^[a-z_]{1,64}$/.test(e.resource_type||''))
    const users=[...new Set(ids.map(x=>uuid(x)))].sort()
    const group=e.group_id?uuid(e.group_id):null
    check(group || ['auth-user-service','messaging-service'].includes(source))
    const args=[uuid(e.event_id),source,type,e.actor_user_id?uuid(e.actor_user_id):null,group,users,e.resource_type,
        uuid(e.resource_id),timestamp(e.occurred_at),timestamp(e.scheduled_for||e.occurred_at)]
    const [row]=await q(`INSERT INTO notification_inbox_events(event_id,source_service,event_type,actor_user_id,group_id,
        recipient_user_ids,resource_type,resource_id,occurred_at,scheduled_for,category)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,category FROM notification_templates WHERE event_type=$3
        ON CONFLICT DO NOTHING RETURNING id`,args)
    const existing=row || (await q(`SELECT id FROM notification_inbox_events WHERE event_id=$1 AND source_service=$2
        AND event_type=$3 AND actor_user_id IS NOT DISTINCT FROM $4 AND group_id IS NOT DISTINCT FROM $5
        AND recipient_user_ids=$6 AND resource_type=$7 AND resource_id=$8 AND occurred_at=$9 AND scheduled_for=$10`,args))[0]
    check(existing)
    return {accepted:true,duplicate:!row,inbox_event_id:existing.id,status:'accepted'}
}
// A deferred event becomes visible only after a signed-in recipient passes owner and Group checks.
export async function syncScoped(q,id,token,authorize){
    const events=await q(`SELECT e.* FROM notification_inbox_events e JOIN notification_templates t USING(event_type)
        WHERE e.processing_status='processed' AND e.group_id IS NOT NULL
        AND e.scheduled_for+make_interval(days=>t.retention_days)>now()
        AND (cardinality(e.recipient_user_ids)=0 OR $1=ANY(e.recipient_user_ids))
        AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.recipient_user_id=$1
            AND n.dedupe_key=e.source_service||':'||e.event_id)
        AND NOT EXISTS(SELECT 1 FROM notification_matches m WHERE m.user_id=$1 AND m.inbox_id=e.id)
        ORDER BY e.scheduled_for,e.id LIMIT 200`,[id])
    if(!events.length)return
    const allowed=await authorize.batch(id,events,token)
    for(const e of allowed)await materialize(q,{...e,recipient_user_ids:[id]},async()=>true)
    await q(`INSERT INTO notification_matches(user_id,inbox_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
        [id,events.map(e=>e.id)])
}
export async function lockAccount(q,id){
    await q('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id])
    return (await q('SELECT * FROM account_lifecycle_state WHERE user_id=$1',[id]))[0]
}
export async function lifecycle(q,e){
    const id=uuid(e.user_id), event=uuid(e.event_id), v=String(e.account_version)
    check(['ACTIVE','SUSPENDED','DELETED'].includes(e.status) && /^[1-9]\d{0,18}$/.test(v) && BigInt(v)<=9223372036854775807n)
    const prev=await lockAccount(q,id)
    const stale=!!prev && (prev.status==='DELETED'|| BigInt(prev.account_version)>=BigInt(v))
    const args=[id,e.status,v,timestamp(e.occurred_at)]
    const rows=await q(`INSERT INTO account_lifecycle_events(user_id,status,account_version,occurred_at,event_id,outcome)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING event_id`,[...args,event,stale?'stale_ignored':'applied'])
    if(rows.length && !stale){
        await q(`INSERT INTO account_lifecycle_state(user_id,status,account_version,occurred_at) VALUES($1,$2,$3,$4)
            ON CONFLICT(user_id) DO UPDATE SET status=$2,account_version=$3,occurred_at=$4,updated_at=now()`,args)
        if(e.status!=='ACTIVE'){
            await revoke(q,id)
            await q("UPDATE notification_delivery_jobs SET status='cancelled',lease_token=NULL WHERE recipient_user_id=$1 AND status IN ('leased','pending')",[id])
            if(e.status==='DELETED'){
                await q('UPDATE notifications SET is_archived=true,archived_at=now() WHERE recipient_user_id=$1',[id])
                await q('DELETE FROM notification_preferences WHERE user_id=$1',[id])
            }
        }
    }
    return {accepted:true,duplicate:!rows.length,stale}
}
export function quiet(p,date=new Date()){
    if(!p.quiet_hours_enabled)return false
    const t=new Intl.DateTimeFormat('en-GB',{timeZone:p.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(date)
    const a=p.quiet_hours_start,b=p.quiet_hours_end
    return a>b?t>=a||t<b:t>=a&&t<b
}
export function enabled(p,e,channel){
    const key={in_app:'inApp',email:'email',web_push:'push'}[channel]
    return !p.muted_groups[e.group_id] && p[channel==='web_push'?'push_enabled':channel+'_enabled'] && p.category_prefs[e.category]?.[key]
}
export async function materialize(q,e,authorize){
    const [t]=await q('SELECT * FROM notification_templates WHERE event_type=$1',[e.event_type])
    for(const id of e.recipient_user_ids){
        const state=await lockAccount(q,id)
        if(state && (state.status!=='ACTIVE'||state.occurred_at>e.occurred_at) || !await authorize(id,e)) continue
        const p=await preferences(q,id)
        const channels=['in_app','email','web_push'].filter(c=>enabled(p,e,c))
        if(!channels.length) continue
        const [n]=await q(`INSERT INTO notifications(recipient_user_id,event_id,source_service,event_type,category,group_id,
            actor_user_id,resource_type,resource_id,title,body_preview,lock_screen_title,lock_screen_body,deep_link_path,
            dedupe_key,priority,expires_at,metadata)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'CircleUp','Open CircleUp to view an update.','/app',
            $12,$13,now()+make_interval(days=>$14),$15) ON CONFLICT DO NOTHING RETURNING id`,
            [id,e.event_id,e.source_service,e.event_type,e.category,e.group_id,e.actor_user_id,e.resource_type,e.resource_id,
            t.in_app_title,t.in_app_body,e.source_service+':'+e.event_id,t.default_priority,t.retention_days,{visible:channels.includes('in_app')}])
        if(!n)continue
        await q(`INSERT INTO notification_audit_logs(actor_service,recipient_user_id,action,resource_type,resource_id)
            VALUES($1,$2,'created','notification',$3)`,[e.source_service,id,n.id])
        for(const channel of channels){
            const devices=channel==='web_push'?await q("SELECT id FROM push_subscriptions WHERE user_id=$1 AND status='active'",[id]):[{}]
            for(const device of devices)await q(`INSERT INTO notification_delivery_jobs(notification_id,recipient_user_id,channel,
                subscription_id,subscription_scope,status,sent_at) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $6='sent' THEN now() END)`,
                [n.id,id,channel,device.id,device.id||'default',channel==='in_app'?'sent':'pending'])
        }
    }
}
