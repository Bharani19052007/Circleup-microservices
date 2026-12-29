const DEFAULT_LIMITS = {
    "conversation:join": { windowMs: 10_000, max: 30 },
    "message:send": { windowMs: 10_000, max: 30 },
    "receipt": { windowMs: 10_000, max: 60 },
    "typing": { windowMs: 10_000, max: 30 },
    "conversation:sync": { windowMs: 10_000, max: 30 },
    "auth:refresh": { windowMs: 60_000, max: 10 }
};

/**
 * Per-user, per-event sliding-window rate limiter for Socket.IO events.
 */
export function createSocketRateLimiter(options = {}) {
    const limits = { ...DEFAULT_LIMITS, ...(options.limits || {}) };
    const buckets = new Map();

    const pruneExpired = (now, windowMs) => {
        if (buckets.size <= 5000) {
            return;
        }
        for (const [key, entry] of buckets.entries()) {
            if (entry.resetAt <= now - windowMs) {
                buckets.delete(key);
            }
        }
    };

    return {
        consume(userId, eventBucket) {
            const rule = limits[eventBucket];
            if (!rule) {
                return { allowed: true, retryAfterSeconds: 0 };
            }

            const now = Date.now();
            pruneExpired(now, rule.windowMs);

            const key = `${userId}:${eventBucket}`;
            let entry = buckets.get(key);
            if (!entry || entry.resetAt <= now) {
                entry = { count: 0, resetAt: now + rule.windowMs };
                buckets.set(key, entry);
            }

            entry.count += 1;
            if (entry.count > rule.max) {
                return {
                    allowed: false,
                    retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
                };
            }

            return { allowed: true, retryAfterSeconds: 0 };
        },

        reset() {
            buckets.clear();
        }
    };
}
