// Call with the SAME transaction as the source write. Only new opted-in events.
export async function enqueue(client,event,destinations=['notification-service']){
    if(event.payload_json && event.payload_json!=='{}')throw new Error('Unexpected payload')
    for(const destination of new Set(destinations)){
        await client.query(`INSERT INTO notification_destinations(source_service,event_id,destination,envelope)
            VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[event.source_service,event.event_id,destination,event])
    }
}
