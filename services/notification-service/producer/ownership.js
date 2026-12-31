// Each query executes only on the named producer's local connection.
export const schemas={
    'auth-user-service':'public','group-service':'group_service','messaging-service':'messaging_service',
    'location-service':'location_service','expense-service':'expense_service','payment-service':'payment_service'
}
export async function owned(client,source,user,eventIds,identity={}){
    const schema=schemas[source]
    if(!Object.hasOwn(schemas,source))throw Error('Unknown owner')
    const args=[user,eventIds]
    if(source==='group-service')args.push(identity.email_confirmed_at?identity.email:null,identity.phone_confirmed_at?identity.phone:null)
    const params=source==='group-service'?'$1,$2,$3,$4,$5':'$1,$2,$3'
    const {rows}=await client.query('SELECT * FROM '+schema+'.notification_resolve('+params+')',[...args,client.decisionKey])
    return rows
}
export async function contexts(client,user,items){
    return (await client.query('SELECT * FROM group_service.notification_context($1,$2,$3)',[user,JSON.stringify(items),client.decisionKey])).rows
}
