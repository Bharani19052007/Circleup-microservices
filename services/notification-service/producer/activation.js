export function activation(env){
    const producer=env.NOTIFICATION_PRODUCER_ENABLED==='true'
    return {
        listen:producer||env.NOTIFICATION_OWNER_GRPC_ENABLED==='true',
        producer
    }
}
