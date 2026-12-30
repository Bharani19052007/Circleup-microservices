export function createRateLimiter({ windowMs = 60_000, max = 120, message = "Too many requests" } = {}) {
    const buckets = new Map();
    return (req, res, next) => {
        const key = `${req.ip || "local"}:${req.user?.id || "anon"}`;
        const now = Date.now();
        let entry = buckets.get(key);
        if (!entry || now >= entry.resetAt) {
            entry = { count: 0, resetAt: now + windowMs };
            buckets.set(key, entry);
        }
        entry.count += 1;
        if (buckets.size > 5000) {
            for (const [k, v] of buckets) {
                if (now >= v.resetAt) buckets.delete(k);
            }
        }
        if (entry.count > max) {
            return res.status(429).json({ success: false, code: "RATE_LIMITED", message });
        }
        next();
    };
}
