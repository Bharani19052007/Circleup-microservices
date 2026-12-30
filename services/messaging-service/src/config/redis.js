import { createClient } from "redis";

const DEFAULT_PREFIX = "cu:msg:";
const SAFE_PREFIX_REGEX = /^[a-zA-Z0-9:_-]{1,32}$/;

const clampInt = (raw, fallback, min, max) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
        return fallback;
    }
    return Math.min(Math.max(Math.trunc(parsed), min), max);
};

export function isMessagingRedisEnabled(env = process.env) {
    return (env.MESSAGING_REDIS_ENABLED || "").trim().toLowerCase() === "true";
}

export function normalizeRedisPrefix(rawPrefix = process.env.MESSAGING_REDIS_PREFIX) {
    const candidate = typeof rawPrefix === "string" && rawPrefix.trim()
        ? rawPrefix.trim()
        : DEFAULT_PREFIX;
    if (!SAFE_PREFIX_REGEX.test(candidate)) {
        throw new Error("Invalid MESSAGING_REDIS_PREFIX configuration");
    }
    return candidate.endsWith(":") ? candidate : `${candidate}:`;
}

export function classifyRedisError(error) {
    if (!error) return "unknown";
    const code = error.code ? String(error.code) : "";
    if (code) return code;
    const msg = String(error.message || "").toLowerCase();
    if (msg.includes("oom")) return "OOM";
    if (msg.includes("wrongpass") || msg.includes("noauth") || msg.includes("auth")) return "AUTH_ERROR";
    if (msg.includes("timeout")) return "ETIMEDOUT";
    if (msg.includes("closed") || msg.includes("disconnect")) return "CONNECTION_CLOSED";
    return "REDIS_ERROR";
}

/**
 * Bound any single Redis command promise so stalled connections never wedge REST or Socket.IO handlers.
 */
export async function withRedisTimeout(promise, timeoutMs = 2_500) {
    const safeTimeout = clampInt(timeoutMs, 2_500, 100, 15_000);
    let timer = null;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    const err = new Error("Redis command timeout");
                    err.code = "ETIMEDOUT";
                    reject(err);
                }, safeTimeout);
                if (typeof timer.unref === "function") timer.unref();
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export function resolveRedisConfig(env = process.env) {
    const enabled = isMessagingRedisEnabled(env);
    if (!enabled) {
        return { enabled: false };
    }

    const rawUrl = (env.MESSAGING_REDIS_URL || "").trim();
    if (!rawUrl || (!rawUrl.startsWith("redis://") && !rawUrl.startsWith("rediss://"))) {
        throw new Error("Valid MESSAGING_REDIS_URL (redis:// or rediss://) is required when MESSAGING_REDIS_ENABLED=true");
    }

    let parsed;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error("Invalid MESSAGING_REDIS_URL syntax");
    }

    const password = (env.MESSAGING_REDIS_PASSWORD || "").trim() || undefined;
    const prefix = normalizeRedisPrefix(env.MESSAGING_REDIS_PREFIX);
    const connectTimeoutMs = clampInt(env.MESSAGING_REDIS_CONNECT_TIMEOUT_MS, 5_000, 500, 30_000);
    const commandTimeoutMs = clampInt(env.MESSAGING_REDIS_COMMAND_TIMEOUT_MS, 2_500, 250, 15_000);
    const maxReconnectDelayMs = clampInt(env.MESSAGING_REDIS_MAX_RECONNECT_MS, 5_000, 250, 30_000);
    const tlsEnabled = parsed.protocol === "rediss:";

    return {
        enabled: true,
        url: rawUrl,
        password,
        prefix,
        connectTimeoutMs,
        commandTimeoutMs,
        maxReconnectDelayMs,
        tlsEnabled
    };
}

function defaultLogger(entry) {
    console.error(JSON.stringify(entry));
}

function attachSanitizedErrorHandler(client, role, logger) {
    client.on("error", (error) => {
        logger({
            timestamp: new Date().toISOString(),
            level: "warn",
            service: "messaging-service",
            component: `redis-${role}`,
            event: "redis_client_error",
            code: classifyRedisError(error)
        });
    });
}

function buildClientOptions(config) {
    return {
        url: config.url,
        ...(config.password ? { password: config.password } : {}),
        socket: {
            connectTimeout: config.connectTimeoutMs,
            ...(config.tlsEnabled ? { tls: true, rejectUnauthorized: true } : {}),
            reconnectStrategy(retries) {
                return Math.min(100 * (2 ** Math.min(retries, 6)), config.maxReconnectDelayMs);
            }
        }
    };
}

/**
 * Create three isolated Redis clients:
 *  - pubClient: Socket.IO Redis adapter publisher
 *  - subClient: Socket.IO Redis adapter subscriber (dedicated Pub/Sub connection)
 *  - cmdClient: Presence, typing, rate limiting, and readiness PING
 */
export async function createMessagingRedisRuntime(options = {}) {
    const config = options.config ?? resolveRedisConfig(options.env ?? process.env);
    if (!config.enabled) {
        return null;
    }

    const logger = options.logger ?? defaultLogger;
    const baseOptions = buildClientOptions(config);

    const pubClient = createClient(baseOptions);
    const subClient = pubClient.duplicate();
    const cmdClient = createClient(baseOptions);

    attachSanitizedErrorHandler(pubClient, "pub", logger);
    attachSanitizedErrorHandler(subClient, "sub", logger);
    attachSanitizedErrorHandler(cmdClient, "cmd", logger);

    try {
        await Promise.race([
            Promise.all([
                pubClient.connect(),
                subClient.connect(),
                cmdClient.connect()
            ]),
            new Promise((_, reject) => {
                const timer = setTimeout(() => {
                    const err = new Error("Redis initial connect timeout");
                    err.code = "ETIMEDOUT";
                    reject(err);
                }, config.connectTimeoutMs);
                if (typeof timer.unref === "function") timer.unref();
            })
        ]);
    } catch (error) {
        await Promise.allSettled([
            pubClient.isOpen ? pubClient.disconnect() : Promise.resolve(),
            subClient.isOpen ? subClient.disconnect() : Promise.resolve(),
            cmdClient.isOpen ? cmdClient.disconnect() : Promise.resolve()
        ]);
        const err = new Error(`Messaging Redis connection failed (${classifyRedisError(error)})`);
        err.code = "REDIS_UNAVAILABLE";
        throw err;
    }

    let closed = false;

    const close = async () => {
        if (closed) return;
        closed = true;
        const closeOne = async (client) => {
            if (!client?.isOpen) return;
            try {
                await Promise.race([
                    client.quit(),
                    new Promise((_, reject) => {
                        const t = setTimeout(() => reject(new Error("quit timeout")), 2_000);
                        if (typeof t.unref === "function") t.unref();
                    })
                ]);
            } catch {
                await client.disconnect().catch(() => {});
            }
        };
        await Promise.allSettled([
            closeOne(cmdClient),
            closeOne(subClient),
            closeOne(pubClient)
        ]);
    };

    return {
        enabled: true,
        prefix: config.prefix,
        commandTimeoutMs: config.commandTimeoutMs,
        pubClient,
        subClient,
        cmdClient,
        close
    };
}

/**
 * Bounded single-attempt Redis readiness check without leaking credentials or addresses.
 */
export async function checkRedisReadiness(redisRuntime, timeoutMs = 2_000) {
    if (!redisRuntime) {
        return { enabled: false, ok: true, status: "DISABLED", code: null };
    }
    const client = redisRuntime.cmdClient;
    if (!client?.isReady) {
        return { enabled: true, ok: false, status: "DOWN", code: "NOT_READY" };
    }
    const safeTimeout = clampInt(timeoutMs, 2_000, 250, 10_000);
    let timer = null;
    try {
        await Promise.race([
            client.ping(),
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    const err = new Error("Redis readiness timeout");
                    err.code = "ETIMEDOUT";
                    reject(err);
                }, safeTimeout);
                if (typeof timer.unref === "function") timer.unref();
            })
        ]);
        return { enabled: true, ok: true, status: "UP", code: null };
    } catch (error) {
        return { enabled: true, ok: false, status: "DOWN", code: classifyRedisError(error) };
    } finally {
        if (timer) clearTimeout(timer);
    }
}
