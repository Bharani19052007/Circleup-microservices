import {ledger,transaction} from './migrationGuard.js'
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import dotenv from "dotenv";

dotenv.config();
const { Client } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, "../../migrations");

export async function runMigrations(client, direction = "up") {
    if(!['up','down'].includes(direction))throw Error('Invalid migration direction')
    return transaction(client,'notification_service',async()=>{
        const files=fs.readdirSync(MIGRATIONS_DIR).filter(f=>f.endsWith('.'+direction+'.sql')).sort()
        if(direction==='down'){
            const {rows:[{name}]}=await client.query('SELECT current_database() AS name')
            if(!/^(cu13_disposable|cu1311_owners_[0-9]+)$/.test(name)||client.host!=='127.0.0.1')
                throw Error('Destructive rollback restricted to local test fixtures')
            for(const file of files.reverse())await client.query(fs.readFileSync(path.join(MIGRATIONS_DIR,file),'utf8'))
            return files
        }
        const untracked=await client.query(`SELECT 1 FROM pg_class
            WHERE relnamespace=to_regnamespace('notification_service') AND relkind IN ('r','p')
            AND to_regclass('notification_service.notification_migration_history') IS NULL LIMIT 1`)
        if(untracked.rowCount)throw Error('Unverified legacy Notification schema')
        await client.query('CREATE SCHEMA IF NOT EXISTS notification_service')
        const once=await ledger(client,'notification_service')
        const applied=[]
        for(const file of files){
            const sql=fs.readFileSync(path.join(MIGRATIONS_DIR,file),'utf8')
            const version=file.slice(0,-7)
            if(await once(version,[sql],async()=>{
                if((await client.query("SELECT to_regclass('notification_service.schema_migrations') AS existing")).rows[0].existing &&
                   (await client.query('SELECT 1 FROM notification_service.schema_migrations WHERE version=$1',[version])).rowCount)
                    throw Error('Unverified legacy migration: '+version)
                await client.query(sql)
            }))applied.push(file)
            if(!(await client.query('SELECT 1 FROM notification_service.schema_migrations WHERE version=$1',[version])).rowCount)
                throw Error('Missing version: '+version)
        }
        return applied
    })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const dir = process.argv[2] === "down" ? "down" : "up";
    const conn = process.env.NOTIFICATION_MIGRATION_DATABASE_URL?.trim();
    if (!conn) {
        console.error("NOTIFICATION_MIGRATION_DATABASE_URL is required to run migrations");
        process.exit(1);
    }
    if(new URL(conn).search) throw Error("Unexpected migration options");
    const caPath = process.env.NOTIFICATION_DB_CA_PATH?.trim();
    const ssl = (caPath && fs.existsSync(caPath) ? { rejectUnauthorized: true, ca: fs.readFileSync(caPath, "utf8") } : { rejectUnauthorized: true });
    const client = new Client({ connectionString: conn, ssl });
    await client.connect();
    try {
        const applied = await runMigrations(client, dir);
        console.log(`Notification migrations (${dir}) completed:`, applied.join(", "));
    } finally {
        await client.end();
    }
}
