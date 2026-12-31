import {fileURLToPath} from 'node:url'
import {loadProtoFile,isValidServiceKey} from './utils/grpcUtils.js'
export const Owner=loadProtoFile(fileURLToPath(new URL('./proto/notification-owner.proto',import.meta.url))).circleup.notification.owner.v1.NotificationOwner
export const prefix=source=>source.replace(/(-user)?-service$/,'').replaceAll('-','_').toUpperCase()
export function direction(env,name){
    const key=env[name]
    if(!isValidServiceKey(key)||Object.entries(env).some(([other,v])=>other!==name && other.endsWith('_GRPC_KEY') &&
        v?.trim().toLowerCase()===key.trim().toLowerCase()))throw Error('Missing or reused service direction')
    return key.trim()
}
