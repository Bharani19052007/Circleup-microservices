// Invoke only with current owner authorization. No pooling or insecure transport fallback.
import {direct,inventory,scope} from './direct.mjs'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {readFileSync,writeFileSync,readdirSync,realpathSync} from 'node:fs'

const dir=process.argv[2]
const root=join(process.env.LOCALAPPDATA,'CircleUp','Phase13.2.1-Backup')
let client
try{
    if(!dir||process.env.CU_OWNER_BACKUP_APPROVED!=='yes'||resolve(dir)!==realpathSync(dir)||
        !resolve(dir).startsWith(root+'\\')||readdirSync(dir).length)throw Error('path')
    const db=await direct()
    client=db.client
    const metadata=await inventory(client)
    const {rows:[snapshot]}=await client.query('SELECT pg_export_snapshot() AS id,transaction_timestamp() AS captured')
    const tables=(await client.query(`SELECT schemaname,tablename FROM pg_tables
        WHERE schemaname=ANY($1) ORDER BY 1,2`,[scope])).rows
    const counts={}
    for(const {schemaname,tablename} of tables){
        if(!/^[a-zA-Z0-9_]+$/.test(tablename))throw Error('identifier')
        const name=schemaname+'.'+tablename
        counts[name]=(await client.query('SELECT count(*) AS n FROM "'+schemaname+'"."'+tablename+'"')).rows[0].n
    }
    const write=(name,obj)=>writeFileSync(join(dir,name),JSON.stringify(obj,null,2)+'\n',{flag:'wx'})
    write('inventory.json',metadata)
    write('counts.json',counts)
    write('roles.json',(await client.query(`SELECT rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,
        rolcanlogin,rolreplication,rolbypassrls,rolconnlimit FROM pg_roles WHERE rolname NOT LIKE 'pg_%' ORDER BY 1`)).rows)
    write('memberships.json',(await client.query(`SELECT pg_get_userbyid(roleid) AS role,
        pg_get_userbyid(member) AS member,admin_option FROM pg_auth_members ORDER BY 1,2`)).rows)
    for(const [name,args] of [['database.dump',['--format=custom']],['schema.sql',['--schema-only']]]){
        const result=spawnSync('C:/Program Files/PostgreSQL/18/bin/pg_dump.exe',
            ['--no-password','--snapshot='+snapshot.id,'--file='+join(dir,name),...args],
            {env:db.env,windowsHide:true,stdio:'pipe',timeout:240000})
        if(result.status!==0)throw Error('dump')
    }
    const hash=name=>createHash('sha256').update(readFileSync(join(dir,name))).digest('hex')
    const files=Object.fromEntries(readdirSync(dir).map(name=>[name,hash(name)]))
    write('manifest.json',{id:process.argv[3],captured:snapshot.captured,tls:db.status,files,
        exclusions:['role passwords','storage objects','managed provider infrastructure','WAL and PITR']})
    for(const [name,value] of Object.entries(files))if(hash(name)!==value)throw Error('digest')
    console.log('Backup verified',process.argv[3],hash('manifest.json'))
}catch(e){console.error('Backup incomplete',e.code||e.name);process.exitCode=1}
finally{await client?.end()}
