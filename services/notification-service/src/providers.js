// Transports are injected. No SMTP, push network or address lookup by default.
const generic={title:'CircleUp',body:'Open CircleUp to view an update.'}
export function adapters({webPush,email,resolveAddress}){
    return {
        web_push:async(job,device)=>webPush.sendNotification({
            endpoint:device.endpoint,keys:{p256dh:device.p256dh_key,auth:device.auth_key}
        },JSON.stringify(generic),{TTL:300}),
        email:async job=>email.sendMail({to:await resolveAddress(job.recipient_user_id),
            subject:generic.title,text:generic.body,messageId:'<'+job.id+'@circleup.invalid>'})
    }
}
export function mockProviders(){
    const sent=new Map()
    async function send(job){sent.set(job.id,{...generic,channel:job.channel})}
    return {sent,email:send,web_push:send}
}
