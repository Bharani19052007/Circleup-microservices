import {createHash} from 'node:crypto'

// Only trusted identifiers and versioned SQL from the local migration inventory.
export async function transaction(client,scope,fn){
    await client.query('BEGIN')
    try{
        await client.query("SET LOCAL lock_timeout='10s'; SET LOCAL search_path=pg_catalog")
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['circleup.notification.'+scope])
        const result=await fn()
        await client.query('COMMIT')
        return result
    }catch(err){
        await client.query('ROLLBACK')
        throw err
    }
}

export function checksum(parts){
    return createHash('sha256').update(JSON.stringify(parts.map(s=>s.replaceAll('\r\n','\n')))).digest('hex')
}

export async function ledger(client,schema){
    if(!/^[a-z_]+$/.test(schema))throw Error('Invalid schema')
    const name=schema+'.notification_migration_history'
    await client.query('CREATE TABLE IF NOT EXISTS '+name+
        '(version text PRIMARY KEY,digest text NOT NULL,installed_at timestamptz DEFAULT now() NOT NULL)')
    await client.query('REVOKE ALL ON '+name+' FROM PUBLIC')
    for(const {rolname} of (await client.query("SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')")).rows)
        await client.query('REVOKE ALL ON '+name+' FROM '+rolname)
    return async (version,parts,apply)=>{
        const digest=checksum(parts)
        const {rows:[old]}=await client.query('SELECT digest FROM '+name+' WHERE version=$1',[version])
        if(old){
            if(old.digest!==digest)throw Error('Migration checksum mismatch: '+version)
            return false
        }
        await apply()
        await client.query('INSERT INTO '+name+'(version,digest) VALUES($1,$2)',[version,digest])
        return true
    }
}
