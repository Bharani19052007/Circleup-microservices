import { withRedisTimeout } from "../config/redis.js";

const FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
    pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

export const DEFAULT_SOCKET_LIMITS = {
    "ws:connect": { windowMs: 60_000, max: 60, failClosed: true },
    "conversation:join": { windowMs: 10_000, max: 30, failClosed: true },
    "message:send": { windowMs: 10_000, max: 30, failClosed: true },
    "receipt": { windowMs: 10_000, max: 60, failClosed: true },
    "typing": { windowMs: 10_000, max: 30, failClosed: false },
    "conversation:sync": { windowMs: 10_000, max: 30, failClosed: true },
    "auth:refresh": { windowMs: 60_000, max: 10, failClosed: true }
};

/**
 * Atomic Redis-backed Socket.IO rate limiter.
 * Security-critical buckets default to failClosed=true so Redis outages never silently bypass limits.
 */
export function createRedisSocketRateLimiter({
    redisClient,
    prefix = "cu:msg:",
    limits = {},
    commandTimeoutMs = 2_500,
    onDegraded = null
} = {}) {
    if (!redisClient) {
        throw new Error("redisClient is required for createRedisSocketRateLimiter");
    }

    const mergedLimits = { ...DEFAULT_SOCKET_LIMITS, ...limits };

    return {
        isDistributed: true,

        async consume(subjectKey, eventBucket) {
            const rule = mergedLimits[eventBucket];
            if (!rule) {
                return { allowed: true, retryAfterSeconds: 0, unavailable: false };
            }

            const key = `${prefix}rl:ws:${eventBucket}:${subjectKey}`;
            try {
                const [countRaw, pttlRaw] = await withRedisTimeout(
                    redisClient.eval(FIXED_WINDOW_LUA, {
                        keys: [key],
                        arguments: [String(rule.windowMs)]
                    }),
                    commandTimeoutMs
                );
                const count = Number(countRaw);
                const retryAfterSeconds = Math.max(1, Math.ceil(Number(pttlRaw) / 1000));
                if (count > rule.max) {
                    return { allowed: false, retryAfterSeconds, unavailable: false };
                }
                return { allowed: true, retryAfterSeconds: 0, unavailable: false };
            } catch {
                if (typeof onDegraded === "function") {
                    onDegraded({ bucket: eventBucket, failClosed: rule.failClosed !== false });
                }
                if (rule.failClosed === false) {
                    return { allowed: true, retryAfterSeconds: 0, unavailable: true, degraded: true };
                }
                return { allowed: false, retryAfterSeconds: 5, unavailable: true };
            }
        },

        reset() {
            // Distributed Redis keys expire automatically via PEXPIRE.
        }
    };
}

/**
 * Atomic Redis-backed Express REST rate limiter.
 * Defaults to failClosed=true (returns HTTP 503 RATE_LIMIT_UNAVAILABLE on Redis outage).
 */
export function createRedisHttpRateLimiter({
    redisClient,
    prefix = "cu:msg:",
    name = "default",
    windowMs = 60_000,
    max = 120,
    message = "Too many messaging requests, please try again later",
    keyGenerator = (req) => req.user?.id || req.ip || req.socket?.remoteAddress || "unknown",
    skip = null,
    commandTimeoutMs = 2_500,
    failClosed = true
} = {}) {
    if (!redisClient) {
        throw new Error("redisClient is required for createRedisHttpRateLimiter");
    }

    return async (req, res, next) => {
        if (typeof skip === "function" && skip(req)) {
            return next();
        }

        const rawKey = keyGenerator(req);
        const subject = typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : "unknown";
        const key = `${prefix}rl:http:${name}:${subject}`;

        try {
            const [countRaw, pttlRaw] = await withRedisTimeout(
                redisClient.eval(FIXED_WINDOW_LUA, {
                    keys: [key],
                    arguments: [String(windowMs)]
                }),
                commandTimeoutMs
            );
            const count = Number(countRaw);
            const remaining = Math.max(0, max - count);
            const resetSeconds = Math.max(1, Math.ceil(Number(pttlRaw) / 1000));

            res.setHeader("RateLimit-Limit", String(max));
            res.setHeader("RateLimit-Remaining", String(remaining));
            res.setHeader("RateLimit-Reset", String(resetSeconds));

            if (count > max) {
                res.setHeader("Retry-After", String(resetSeconds));
                return res.status(429).json({
                    success: false,
                    message
                });
            }
            return next();
        } catch {
            if (!failClosed) {
                return next();
            }
            res.setHeader("Retry-After", "5");
            return res.status(503).json({
                success: false,
                code: "RATE_LIMIT_UNAVAILABLE",
                message: "Rate limiting dependency temporarily unavailable"
            });
        }
    };
}
