import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeDbPool, getDbPool } from "./db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_MIGRATIONS_DIR = path.resolve(__dirname, "../../migrations");

const UP_SUFFIX = ".up.sql";
const DOWN_SUFFIX = ".down.sql";

function listMigrationVersions(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
    const files = fs.readdirSync(migrationsDir);
    return files
        .filter((f) => f.endsWith(UP_SUFFIX))
        .map((f) => f.slice(0, -UP_SUFFIX.length))
        .sort();
}

async function ensureMigrationsTable(client) {
    await client.query("CREATE SCHEMA IF NOT EXISTS messaging_service");
    await client.query(`
        CREATE TABLE IF NOT EXISTS messaging_service.schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
}

async function hasSchemaAndMigrationsTable(client) {
    const res = await client.query(`
        SELECT to_regclass('messaging_service.schema_migrations') AS tbl
    `);
    return Boolean(res.rows[0]?.tbl);
}

/**
 * Apply all pending .up.sql migrations in version order.
 */
export async function migrateUp(pool = getDbPool(), migrationsDir = DEFAULT_MIGRATIONS_DIR) {
    const versions = listMigrationVersions(migrationsDir);
    const client = await pool.connect();
    const appliedNow = [];

    try {
        await client.query("BEGIN");
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query("SELECT pg_advisory_xact_lock(hashtext('messaging_service.migrations'))");
        await ensureMigrationsTable(client);
        const existingRes = await client.query(
            "SELECT version FROM messaging_service.schema_migrations ORDER BY version ASC"
        );
        const appliedSet = new Set(existingRes.rows.map((r) => r.version));

        for (const version of versions) {
            if (appliedSet.has(version)) {
                continue;
            }
            const sql = fs.readFileSync(path.join(migrationsDir, `${version}${UP_SUFFIX}`), "utf8");
            // Keep the files standalone, but commit their work and ledger together here.
            const body = sql.match(/^(?:\s|--[^\n]*\n)*BEGIN;([\s\S]*)COMMIT;\s*$/i);
            if (!body || /^\s*(?:BEGIN|COMMIT|ROLLBACK);/im.test(body[1])) {
                throw new Error(`Unexpected transaction boundaries in ${version}`);
            }
            await client.query(body[1]);
            await client.query(
                "INSERT INTO messaging_service.schema_migrations (version) VALUES ($1)",
                [version]
            );
            appliedNow.push(version);
        }

        await client.query("COMMIT");
        return appliedNow;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Roll back applied migrations in reverse order (all if steps omitted, or N steps).
 */
export async function migrateDown(pool = getDbPool(), steps = Infinity, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
    const client = await pool.connect();
    const reverted = [];

    try {
        const exists = await hasSchemaAndMigrationsTable(client);
        if (!exists) {
            return reverted;
        }

        const existingRes = await client.query(
            "SELECT version FROM messaging_service.schema_migrations ORDER BY version DESC"
        );
        const versions = existingRes.rows.map((r) => r.version);

        for (const version of versions) {
            if (reverted.length >= steps) {
                break;
            }
            const downPath = path.join(migrationsDir, `${version}${DOWN_SUFFIX}`);
            if (!fs.existsSync(downPath)) {
                throw new Error(`Missing down migration file for version ${version}`);
            }
            const sql = fs.readFileSync(downPath, "utf8");
            await client.query(sql);

            const stillExists = await hasSchemaAndMigrationsTable(client);
            if (stillExists) {
                await client.query(
                    "DELETE FROM messaging_service.schema_migrations WHERE version = $1",
                    [version]
                );
            }
            reverted.push(version);
        }

        return reverted;
    } finally {
        client.release();
    }
}

export async function getAppliedMigrations(pool = getDbPool()) {
    const client = await pool.connect();
    try {
        if (!(await hasSchemaAndMigrationsTable(client))) {
            return [];
        }
        const res = await client.query(
            "SELECT version, applied_at FROM messaging_service.schema_migrations ORDER BY version ASC"
        );
        return res.rows;
    } finally {
        client.release();
    }
}

// CLI execution when invoked directly
const isCli = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isCli) {
    const cmd = process.argv[2] || "up";
    try {
        if (cmd === "up") {
            const applied = await migrateUp();
            console.log("Applied messaging_service migrations:", applied);
        } else if (cmd === "down") {
            const stepsArg = process.argv[3] ? Number(process.argv[3]) : 1;
            const reverted = await migrateDown(undefined, stepsArg);
            console.log("Reverted messaging_service migrations:", reverted);
        } else {
            console.error(`Unknown migration command: ${cmd}`);
            process.exitCode = 1;
        }
    } finally {
        await closeDbPool();
    }
}
