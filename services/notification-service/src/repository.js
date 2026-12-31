import {withUserTransaction,withServiceTransaction} from './config/db.js'
import {normalizeUuid as uuid,ALLOWED_CATEGORIES,TIME_HHMM_REGEX,AppError} from './utils/errors.js'

export function check(ok,status=400){
    if(!ok) throw new AppError(status,'REJECTED','Request rejected')
}
export function repository(pool){
    const scope=fn=>async c=>{
        await c.query('SET LOCAL search_path=pg_catalog,notification_service')
        return fn(async(sql,args=[]) => (await c.query(sql,args)).rows)
    }
    return {
        user:(id,fn)=>withUserTransaction(pool,id,scope(fn)),
        service:fn=>withServiceTransaction(pool,scope(fn))
    }
}
export async function preferences(q,id,lock=false){
    await q('INSERT INTO notification_preferences(user_id) VALUES($1) ON CONFLICT DO NOTHING',[id])
    return (await q('SELECT * FROM notification_preferences WHERE user_id=$1'+(lock?' FOR UPDATE':''),[id]))[0]
}
export function validatePrefs(p){
    check(p && Object.keys(p).length)
    for(const [key,v] of Object.entries(p)){
        if(['in_app_enabled','email_enabled','push_enabled','quiet_hours_enabled'].includes(key)) check(typeof v==='boolean')
        else if(key==='timezone'){
            check(typeof v==='string' && v.length<=64)
            try{new Intl.DateTimeFormat('en',{timeZone:v})}catch{check(false)}
        }else if(['quiet_hours_start','quiet_hours_end'].includes(key)) check(typeof v==='string' && TIME_HHMM_REGEX.test(v))
        else {
            check(['category_prefs','muted_groups'].includes(key) && v?.constructor===Object)
            for(const [k,state] of Object.entries(v)){
                if(key==='muted_groups') check(uuid(k)===k && typeof state==='boolean')
                else check(ALLOWED_CATEGORIES.has(k) && state?.constructor===Object &&
                    Object.keys(state).length===3 && ['push','email','inApp'].every(c=>typeof state[c]==='boolean'))
            }
        }
    }
}
export async function updatePrefs(q,id,p){
    validatePrefs(p)
    await preferences(q,id)
    const fields=Object.keys(p).map((k,i)=>k+'=$'+(i+2))
    return (await q('UPDATE notification_preferences SET '+fields.join(',')+',updated_at=now() WHERE user_id=$1 RETURNING *',[id,...Object.values(p)]))[0]
}

// Use database timestamp precision for the keyset, including ties within one millisecond.
export async function visible(q,id,authorize,batch,compact=false){
    const details=compact?'':'title,body_preview,created_at::text AS created_at,'
    const rows=await q(`SELECT id,category,${details}event_type,source_service,event_id,group_id,
        resource_type,resource_id,is_read FROM notifications
        WHERE recipient_user_id=$1 AND NOT is_archived AND expires_at>now()
        AND coalesce(metadata->>'visible','true')='true' ORDER BY notifications.created_at DESC,id DESC`,[id])
    if(batch)return batch(rows)
    const allowed=[]
    for(const row of rows) if(await authorize(id,row)) allowed.push(row)
    return allowed
}
export async function register(q,id,{endpoint,keys}={},vault){
    check(vault,503)
    check(typeof endpoint==='string' && endpoint.length<=1024 &&
        /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com)\/[A-Za-z0-9/_:=-]+$/.test(endpoint))
    check(typeof keys?.p256dh==='string' && /^[\w-]{87}$/.test(keys.p256dh) &&
        typeof keys.auth==='string' && /^[\w-]{22}$/.test(keys.auth))
    try{
        const [row]=await q(`INSERT INTO push_subscriptions(user_id,endpoint,p256dh_key,auth_key,sealed_device) VALUES($1,$2,$3,'redacted',$4)
        ON CONFLICT(endpoint) DO UPDATE SET updated_at=now() WHERE push_subscriptions.user_id=$1
        AND push_subscriptions.status='active' AND push_subscriptions.p256dh_key=$3 RETURNING id`,
        [id,...vault.seal(id,endpoint,keys)])
        check(row,409)
        return row
    }catch(e){if(e.code==='42501') check(false,409);throw e}
}
export async function revoke(q,id,device=null){
    return q(`UPDATE push_subscriptions SET status='revoked',revoked_at=now(),sealed_device=NULL,
        endpoint='revoked:'||id,p256dh_key=repeat('-',16),auth_key=repeat('-',8)
        WHERE user_id=$1 AND ($2::uuid IS NULL OR id=$2) AND status='active' RETURNING id`,[id,device])
}
