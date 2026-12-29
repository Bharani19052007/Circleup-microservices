const DEFAULT_MAX_KEYS = 10000;

/**
 * Bounded-memory fixed-window rate limiter middleware with zero external dependencies.
 */
export function createRateLimiter({
    windowMs = 60_000,
    max = 120,
    message = "Too many messaging requests, please try again later",
    keyGenerator = (req) => req.user?.id || req.ip || req.socket?.remoteAddress || "unknown",
    skip = null
} = {}) {
    const hits = new Map();

    const pruneExpired = (now) => {
        for (const [key, entry] of hits) {
            if (entry.resetAt <= now) {
                hits.delete(key);
            }
        }
    };

    return (req, res, next) => {
        if (typeof skip === "function" && skip(req)) {
            return next();
        }

        const now = Date.now();
        if (hits.size >= DEFAULT_MAX_KEYS) {
            pruneExpired(now);
            if (hits.size >= DEFAULT_MAX_KEYS) {
                const oldestKey = hits.keys().next().value;
                if (oldestKey !== undefined) {
                    hits.delete(oldestKey);
                }
            }
        }

        const rawKey = keyGenerator(req);
        const key = typeof rawKey === "string" && rawKey.trim() ? rawKey.trim() : "unknown";
        let entry = hits.get(key);

        if (!entry || entry.resetAt <= now) {
            entry = {
                count: 0,
                resetAt: now + windowMs
            };
            hits.set(key, entry);
        }

        entry.count += 1;

        const remaining = Math.max(0, max - entry.count);
        const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

        res.setHeader("RateLimit-Limit", String(max));
        res.setHeader("RateLimit-Remaining", String(remaining));
        res.setHeader("RateLimit-Reset", String(resetSeconds));

        if (entry.count > max) {
            res.setHeader("Retry-After", String(resetSeconds));
            return res.status(429).json({
                success: false,
                message
            });
        }

        return next();
    };
}
