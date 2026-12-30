import fs from "node:fs";
import pg from "pg";
import { normalizeUuid } from "../utils/errors.js";

const { Pool } = pg;

const CONNECTION_ERROR_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EPIPE",
    "ENOTFOUND",
    "57P01",
    "57P02",
    "57P03",
    "08000",
    "08001",
    "08003",
    "08004",
    "08006",
    "53300"
]);

export function isTransientDbError(error) {
    if (!error) return false;
    if (CONNECTION_ERROR_CODES.has(error.code)) return true;
    const msg = String(error.message || "").toLowerCase();
    return msg.includes("connection terminated") || msg.includes("timeout expired") || msg.includes("not queryable");
}

function buildSslConfig(env = process.env) {
    const raw = (env.EXPENSE_DB_SSL ?? "true").trim().toLowerCase();
    if (raw === "false" || raw === "0") {
        return false;
    }
    const caPath = env.EXPENSE_DB_CA_PATH?.trim();
    if (caPath && fs.existsSync(caPath)) {
        return { rejectUnauthorized: true, ca: fs.readFileSync(caPath, "utf8") };
    }
    return { rejectUnauthorized: true };
}

let sharedPool = null;
let closingPromise = null;

export function createDbPool(env = process.env) {
    const connectionString = env.EXPENSE_DATABASE_URL?.trim();
    if (!connectionString) {
        return null;
    }
    const pool = new Pool({
        connectionString,
        ssl: buildSslConfig(env),
        max: Number(env.EXPENSE_DB_POOL_MAX || 10),
        idleTimeoutMillis: Number(env.EXPENSE_DB_IDLE_TIMEOUT_MS || 30_000),
        connectionTimeoutMillis: Number(env.EXPENSE_DB_CONN_TIMEOUT_MS || 5_000),
        statement_timeout: Number(env.EXPENSE_DB_STATEMENT_TIMEOUT_MS || 10_000)
    });

    // Prevent unhandled idle-client disconnect crashes (e.g. pooler maintenance).
    pool.on("error", (err) => {
        console.warn("Expense database idle client error:", err?.code || err?.name || "DB_ERROR");
    });

    return pool;
}

export function getPool() {
    if (!sharedPool) {
        sharedPool = createDbPool(process.env);
    }
    return sharedPool;
}

export async function withGroupTransaction(pool, { groupId, userId }, fn) {
    if (!pool) {
        throw Object.assign(new Error("Expense database unavailable"), { code: "ECONNREFUSED" });
    }
    const safeGroupId = normalizeUuid(groupId);
    const safeUserId = normalizeUuid(userId);
    const client = await pool.connect();
    let broken = false;
    // pg detaches pool's error listener while checked out; guard active-client drops.
    const onClientError = (err) => {
        broken = true;
        console.warn("Expense database active client error:", err?.code || err?.name || "DB_ERROR");
    };
    client.on("error", onClientError);
    try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_group_id', $1, true)", [safeGroupId]);
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [safeUserId]);
        await client.query("SELECT set_config('app.service_scope', '', true)");
        const result = await fn(client, { groupId: safeGroupId, userId: safeUserId });
        await client.query("COMMIT");
        return result;
    } catch (error) {
        if (isTransientDbError(error)) broken = true;
        await client.query("ROLLBACK").catch(() => { broken = true; });
        throw error;
    } finally {
        if (broken) {
            // Keep a silent destroy-guard on discarded clients so trailing pg TCP FIN errors
            // after 57P01 never become uncaughtException.
            client.removeListener("error", onClientError);
            client.on("error", () => {});
            client.release(true);
        } else {
            client.removeListener("error", onClientError);
            client.release(false);
        }
    }
}

export async function withServiceTransaction(pool, fn) {
    if (!pool) {
        throw Object.assign(new Error("Expense database unavailable"), { code: "ECONNREFUSED" });
    }
    const client = await pool.connect();
    let broken = false;
    // pg detaches pool's error listener while checked out; guard active-client drops.
    const onClientError = (err) => {
        broken = true;
        console.warn("Expense database active client error:", err?.code || err?.name || "DB_ERROR");
    };
    client.on("error", onClientError);
    try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_group_id', '', true)");
        await client.query("SELECT set_config('app.current_user_id', '', true)");
        await client.query("SELECT set_config('app.service_scope', 'service', true)");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        if (isTransientDbError(error)) broken = true;
        await client.query("ROLLBACK").catch(() => { broken = true; });
        throw error;
    } finally {
        if (broken) {
            client.removeListener("error", onClientError);
            client.on("error", () => {});
            client.release(true);
        } else {
            client.removeListener("error", onClientError);
            client.release(false);
        }
    }
}

export async function checkDbReadiness(pool = getPool()) {
    if (!pool) {
        return { ok: false, reason: "DB_NOT_CONFIGURED" };
    }
    try {
        await pool.query({ text: "SELECT 1 AS ok", query_timeout: 3000 });
        return { ok: true };
    } catch (err) {
        return { ok: false, reason: err?.code || "DB_UNAVAILABLE" };
    }
}

export function closeDbPool(pool = sharedPool) {
    if (!pool) return Promise.resolve();
    if (pool === sharedPool) {
        closingPromise ??= pool.end().finally(() => {
            sharedPool = null;
            closingPromise = null;
        });
        return closingPromise;
    }
    return pool.end();
}
