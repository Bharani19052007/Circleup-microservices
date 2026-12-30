import fs from "node:fs";
import pg from "pg";
import { normalizeUuid } from "../utils/errors.js";

const { Pool } = pg;

const CONNECTION_ERROR_CODES = new Set([
    "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENOTFOUND",
    "57P01", "57P02", "57P03",
    "08000", "08001", "08003", "08004", "08006", "53300"
]);

export function isTransientDbError(error) {
    if (!error) return false;
    if (CONNECTION_ERROR_CODES.has(error.code)) return true;
    const msg = String(error.message || "").toLowerCase();
    return msg.includes("connection terminated") || msg.includes("timeout expired") || msg.includes("not queryable");
}

function buildSslConfig(env = process.env) {
    const raw = (env.PAYMENT_DB_SSL ?? "true").trim().toLowerCase();
    if (raw === "false" || raw === "0") return false;
    const caPath = env.PAYMENT_DB_CA_PATH?.trim();
    if (caPath && fs.existsSync(caPath)) {
        return { rejectUnauthorized: true, ca: fs.readFileSync(caPath, "utf8") };
    }
    return { rejectUnauthorized: true };
}

let sharedPool = null;
let closingPromise = null;

export function createDbPool(env = process.env) {
    const connectionString = env.PAYMENT_DATABASE_URL?.trim();
    if (!connectionString) return null;
    const pool = new Pool({
        connectionString,
        ssl: buildSslConfig(env),
        max: Number(env.PAYMENT_DB_POOL_MAX || 10),
        idleTimeoutMillis: Number(env.PAYMENT_DB_IDLE_TIMEOUT_MS || 30_000),
        connectionTimeoutMillis: Number(env.PAYMENT_DB_CONN_TIMEOUT_MS || 5_000),
        statement_timeout: Number(env.PAYMENT_DB_STATEMENT_TIMEOUT_MS || 10_000)
    });
    pool.on("error", (err) => {
        console.warn("Payment database idle client error:", err?.code || err?.name || "DB_ERROR");
    });
    return pool;
}

export function getPool() {
    if (!sharedPool) sharedPool = createDbPool(process.env);
    return sharedPool;
}

async function runScopedTx(pool, gucs, fn) {
    if (!pool) {
        throw Object.assign(new Error("Payment database unavailable"), { code: "ECONNREFUSED" });
    }
    const client = await pool.connect();
    let broken = false;
    // pg detaches pool.on('error') while checked out; guard active-client drops.
    const onClientError = (err) => {
        broken = true;
        console.warn("Payment database active client error:", err?.code || err?.name || "DB_ERROR");
    };
    client.on("error", onClientError);
    try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_group_id', $1, true)", [gucs.groupId]);
        await client.query("SELECT set_config('app.current_user_id', $1, true)", [gucs.userId]);
        await client.query("SELECT set_config('app.service_scope', $1, true)", [gucs.serviceScope]);
        const result = await fn(client, gucs);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        if (isTransientDbError(error)) broken = true;
        await client.query("ROLLBACK").catch(() => { broken = true; });
        throw error;
    } finally {
        if (broken) {
            // Keep a no-op error guard on discarded broken clients so trailing TCP FIN
            // errors emitted by pg during destroy never become uncaughtException.
            client.removeListener("error", onClientError);
            client.on("error", () => {});
            client.release(true);
        } else {
            client.removeListener("error", onClientError);
            client.release(false);
        }
    }
}

export function withGroupTransaction(pool, { groupId, userId }, fn) {
    return runScopedTx(
        pool,
        { groupId: normalizeUuid(groupId, "groupId"), userId: normalizeUuid(userId, "userId"), serviceScope: "" },
        fn
    );
}

export function withServiceTransaction(pool, fn) {
    return runScopedTx(
        pool,
        { groupId: "", userId: "", serviceScope: "service" },
        fn
    );
}

export async function checkDbReadiness(pool = getPool()) {
    if (!pool) return { ok: false, reason: "DB_NOT_CONFIGURED" };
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
