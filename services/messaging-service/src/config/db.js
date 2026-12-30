import "dotenv/config";
import pg from "pg";
import { requireUuid } from "../utils/errors.js";

const { Pool } = pg;

let sharedPool = null;
let closingPromise = null;

const clampInt = (raw, fallback, min, max) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }
    return Math.min(Math.max(Math.trunc(parsed), min), max);
};

const DB_UNAVAILABLE_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EHOSTUNREACH",
    "EPIPE",
    "08000",
    "08001",
    "08003",
    "08004",
    "08006",
    "08007",
    "08P01",
    "57P01",
    "57P02",
    "57P03",
    "53300"
]);

/**
 * Identify transient PostgreSQL connection/availability failures without leaking messages.
 */
export function isDbUnavailableError(error) {
    if (!error) {
        return false;
    }
    if (error.code && DB_UNAVAILABLE_CODES.has(String(error.code))) {
        return true;
    }
    const msg = String(error.message || "").toLowerCase();
    return (
        msg.includes("connection terminated unexpectedly") ||
        msg.includes("connection terminated") ||
        msg.includes("timeout exceeded when trying to connect") ||
        msg.includes("query read timeout") ||
        msg.includes("server closed the connection unexpectedly") ||
        msg.includes("client has encountered a connection error")
    );
}

export function classifyDbError(error) {
    if (!error) {
        return "unknown";
    }
    if (error.code && DB_UNAVAILABLE_CODES.has(String(error.code))) {
        return String(error.code);
    }
    const msg = String(error.message || "").toLowerCase();
    if (msg.includes("timeout")) {
        return "timeout";
    }
    if (msg.includes("connection terminated") || msg.includes("closed the connection")) {
        return "connection_terminated";
    }
    return error.code ? String(error.code) : "db_error";
}

function defaultPoolLogger(entry) {
    console.error(JSON.stringify(entry));
}

/**
 * Register a sanitized idle-client error handler so transient pooler drops do not crash the process.
 */
export function attachPoolErrorHandler(pool, logger = defaultPoolLogger) {
    const state = {
        idleErrorCount: 0,
        lastErrorAt: null,
        lastErrorCategory: null
    };

    if (pool && typeof pool.on === "function") {
        pool.on("error", (error) => {
            state.idleErrorCount += 1;
            state.lastErrorAt = new Date().toISOString();
            state.lastErrorCategory = classifyDbError(error);

            logger({
                timestamp: state.lastErrorAt,
                level: "error",
                service: "messaging-service",
                component: "pg-pool",
                event: "idle_client_error",
                code: error?.code ? String(error.code) : null,
                name: error?.name || "Error",
                category: state.lastErrorCategory
            });
        });
    }

    return state;
}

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

    const max = clampInt(options.max ?? process.env.PGPOOL_MAX, 10, 1, 50);
    const connectionTimeoutMillis = clampInt(
        options.connectionTimeoutMillis ?? process.env.PG_CONNECT_TIMEOUT_MS,
        5_000,
        1_000,
        30_000
    );
    const queryTimeout = clampInt(
        options.query_timeout ?? process.env.PG_QUERY_TIMEOUT_MS,
        15_000,
        1_000,
        120_000
    );
    const idleTimeoutMillis = clampInt(
        options.idleTimeoutMillis ?? process.env.PG_IDLE_TIMEOUT_MS,
        30_000,
        1_000,
        300_000
    );

    const pool = new Pool({
        connectionString,
        max,
        idleTimeoutMillis,
        connectionTimeoutMillis,
        query_timeout: queryTimeout,
        keepAlive: options.keepAlive ?? true,
        keepAliveInitialDelayMillis: 10_000,
        ssl: useSsl ? { rejectUnauthorized: true } : false,
        options: "-c search_path=messaging_service"
    });

    const errorState = attachPoolErrorHandler(pool, options.logger);
    Object.defineProperty(pool, "__circleupErrorState", {
        value: errorState,
        enumerable: false
    });

    return pool;
}

export function getDbPool() {
    if (!sharedPool) {
        sharedPool = createDbPool();
    }
    return sharedPool;
}

/**
 * Bounded, single-attempt read-only readiness probe (never throws or leaks credentials).
 */
export async function checkDbReadiness(pool = getDbPool(), timeoutMs = 3_000) {
    const safeTimeout = clampInt(timeoutMs, 3_000, 250, 15_000);
    let timer = null;
    try {
        const probePromise = pool.query("SELECT 1 AS ready");
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => {
                const err = new Error("Readiness probe timeout");
                err.code = "ETIMEDOUT";
                reject(err);
            }, safeTimeout);
            if (typeof timer.unref === "function") {
                timer.unref();
            }
        });
        await Promise.race([probePromise, timeoutPromise]);
        return { ok: true, code: null };
    } catch (error) {
        return { ok: false, code: classifyDbError(error) };
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}

/**
 * Execute an asynchronous callback inside a single PostgreSQL transaction.
 * Automatically rolls back on error and discards broken connections without swallowing query failures.
 */
export async function withTransaction(callback, pool = getDbPool()) {
    const client = await pool.connect();
    let destroyError = null;
    try {
        await client.query("BEGIN");
        const result = await callback(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        if (isDbUnavailableError(error)) {
            destroyError = error;
        }
        await client.query("ROLLBACK").catch(() => {
            destroyError = error;
        });
        throw error;
    } finally {
        client.release(destroyError || undefined);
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

/**
 * Bind the authenticated actor UUID strictly to the current PostgreSQL transaction
 * (`is_local = true`), preventing cross-user leakage across pooled connections.
 */
export async function setTransactionActor(client, actorId) {
    const uid = requireUuid(actorId, "actorId");
    await client.query("SELECT set_config('app.current_user_id', $1, true)", [uid]);
    return uid;
}

export async function withActorTransaction(actorId, callback, pool = getDbPool()) {
    const uid = requireUuid(actorId, "actorId");
    return withTransaction(async (client) => {
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [uid]);
        return callback(client);
    }, pool);
}

export function runInActorTransaction(actorId, dbOrClient, fn) {
    const uid = requireUuid(actorId, "actorId");
    if (
        dbOrClient &&
        typeof dbOrClient.query === "function" &&
        typeof dbOrClient.release === "function"
    ) {
        return setTransactionActor(dbOrClient, uid).then(() => fn(dbOrClient));
    }
    return withActorTransaction(uid, fn, dbOrClient ?? getDbPool());
}

export async function closeDbPool() {
    if (closingPromise) {
        return closingPromise;
    }
    if (!sharedPool) {
        return;
    }
    const pool = sharedPool;
    sharedPool = null;
    closingPromise = pool.end().finally(() => {
        closingPromise = null;
    });
    await closingPromise;
}
