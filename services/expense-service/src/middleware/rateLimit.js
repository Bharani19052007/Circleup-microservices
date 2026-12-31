export function createRateLimiter({ windowMs = 60_000, max = 120, message = "Too many requests" } = {}) {
    const hits = new Map();
    const timer = setInterval(() => {
        const now = Date.now();
        for (const [k, entry] of hits.entries()) {
            if (entry.resetAt <= now) hits.delete(k);
        }
    }, Math.max(windowMs, 30_000));
    if (typeof timer.unref === "function") timer.unref();

    return (req, res, next) => {
        const key = req.user?.id || req.ip || "anon";
        const now = Date.now();
        let entry = hits.get(key);
        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + windowMs };
            hits.set(key, entry);
        }
        entry.count += 1;
        if (entry.count > max) {
            const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            res.setHeader("Retry-After", String(retryAfter));
            return res.status(429).json({
                success: false,
                code: "RATE_LIMITED",
                message
            });
        }
        next();
    };
}
