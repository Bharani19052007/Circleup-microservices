import "dotenv/config";
import pg from "pg";

const { Pool } = pg;

let sharedPool = null;

/**
 * Create a PostgreSQL Pool scoped to messaging_service schema.
 */
export function createDbPool(options = {}) {
    const connectionString = options.connectionString ?? process.env.MESSAGING_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString || typeof connectionString !== "string") {
        throw new Error("MESSAGING_DATABASE_URL is required");
    }

    const useSsl = options.ssl !== undefined
        ? options.ssl
        : process.env.PG_SSL === "true";

    return new Pool({
        connectionString,
        max: Number(options.max ?? process.env.PGPOOL_MAX ?? 10),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        ssl: useSsl ? { rejectUnauthorized: true } : false,
        options: "-c search_path=messaging_service"
    });
}

export function getDbPool() {
    if (!sharedPool) {
        sharedPool = createDbPool();
    }
    return sharedPool;
}

/**
 * Execute an asynchronous callback inside a single PostgreSQL transaction.
 * Automatically rolls back if any statement throws.
 */
export async function withTransaction(callback, pool = getDbPool()) {
    const client = await pool.connect();
    try {
        await client.query("BEGIN");
        const result = await callback(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

export function runInTransaction(dbOrClient, fn) {
    if (
        dbOrClient &&
        typeof dbOrClient.query === "function" &&
        typeof dbOrClient.release === "function"
    ) {
        return fn(dbOrClient);
    }
    return withTransaction(fn, dbOrClient ?? getDbPool());
}

export async function closeDbPool() {
    if (sharedPool) {
        const pool = sharedPool;
        sharedPool = null;
        await pool.end();
    }
}
