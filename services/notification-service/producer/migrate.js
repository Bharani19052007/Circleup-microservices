import {readFileSync} from 'node:fs'
import {schemas} from './ownership.js'
import {transaction,ledger} from '../src/config/migrationGuard.js'

const read=name=>readFileSync(new URL(name+'.sql',import.meta.url),'utf8')

// SQL fragments are private to this runner. Never run a partial install separately.
export async function migrateProducer(client,source,{rollback=false,contacts=false}={}){
    if(!Object.hasOwn(schemas,source)||contacts&&source!=='auth-user-service')throw Error('Invalid owner')
    const schema=schemas[source],name=source.split('-')[0]
    const version='001_notification_capture_'+name
    return transaction(client,schema,async()=>{
        if(!(await client.query('SELECT to_regnamespace($1) AS ns',[schema])).rows[0].ns)throw Error('Missing owner schema')
        const once=await ledger(client,schema)
        await client.query('SET LOCAL search_path='+schema+',pg_temp')
        const history=schema+'.notification_migration_history'
        if(rollback){
            if(!(await client.query('SELECT 1 FROM '+history+' WHERE version=$1',[version])).rowCount)return false
            await client.query(read('rollback'))
            await client.query('DELETE FROM '+history+' WHERE version=ANY($1)',[[version,'002_notification_contacts']])
            return true
        }
        const base=read('install')
        await once('000_notification_queue',[base],()=>client.query(base))
        const sql=[read(name),read('decisions/'+name),read('grants')]
        const changed=await once(version,sql,async()=>{
            for(const part of sql)await client.query(part)
        })
        if(contacts){
            const projection=read('offline-auth-projection')
            await once('002_notification_contacts',[projection],()=>client.query(projection))
        }
        return changed
    })
}
