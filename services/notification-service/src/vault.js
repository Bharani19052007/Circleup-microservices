import {createCipheriv,createDecipheriv,createHmac,hkdfSync,randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'

export function deviceVault(master){
    if(!Buffer.isBuffer(master)||master.length!==32)throw Error('Expected a dedicated 32-byte device key')
    const derive=label=>hkdfSync('sha256',master,'circleup.notification.v1',label,32)
    const encryption=derive('encryption'),lookup=derive('lookup')
    const digest=value=>'v1:'+createHmac('sha256',lookup).update(value).digest('hex')
    return {
        seal(user,endpoint,keys){
            const index=digest(endpoint)
            const iv=randomBytes(12)
            const cipher=createCipheriv('aes-256-gcm',encryption,iv)
            cipher.setAAD(Buffer.from(user+':'+index))
            const body=JSON.stringify({endpoint,p256dh_key:keys.p256dh,auth_key:keys.auth})
            const ciphertext=Buffer.concat([cipher.update(body),cipher.final()])
            return [index,digest(user+':'+body),Buffer.concat([iv,cipher.getAuthTag(),ciphertext])]
        },
        open(row){
            const data=row.sealed_device
            const cipher=createDecipheriv('aes-256-gcm',encryption,data.subarray(0,12))
            cipher.setAAD(Buffer.from(row.user_id+':'+row.endpoint))
            cipher.setAuthTag(data.subarray(12,28))
            return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString())
        }
    }
}
export const loadVault=path=>path?deviceVault(readFileSync(path)):null
