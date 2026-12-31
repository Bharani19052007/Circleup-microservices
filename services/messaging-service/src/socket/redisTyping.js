const START_TYPING_LUA = `
redis.call('SET', KEYS[1], '1', 'PX', ARGV[1])
local throttled = redis.call('SET', KEYS[2], '1', 'NX', 'PX', ARGV[2])
return throttled and 1 or 0
`;

/**
 * Redis-backed ephemeral typing indicator tracker.
 * Typing indicators auto-expire via Redis PX TTL and are never stored in PostgreSQL.
 */
export function createRedisTypingTracker({
    redisClient,
    prefix = "cu:msg:",
    expireMs = 5_000,
    minEmitIntervalMs = 1_000,
    onDegraded = null
} = {}) {
    if (!redisClient) {
        throw new Error("redisClient is required for createRedisTypingTracker");
    }

    const safeExpireMs = Number.isFinite(expireMs) ? Math.max(200, Math.trunc(expireMs)) : 5_000;
    const safeMinIntervalMs = Number.isFinite(minEmitIntervalMs) ? Math.max(0, Math.trunc(minEmitIntervalMs)) : 1_000;
    const expiryTimers = new Map();

    const typingKey = (conversationId, userId) => `${prefix}typing:${conversationId}:${userId}`;
    const throttleKey = (conversationId, userId) => `${prefix}typing_throttle:${conversationId}:${userId}`;
    const mapKey = (conversationId, userId) => `${conversationId}:${userId}`;

    const clearTimer = (key) => {
        const timer = expiryTimers.get(key);
        if (timer) {
            clearTimeout(timer);
            expiryTimers.delete(key);
        }
    };

    const warnDegraded = (event) => {
        if (typeof onDegraded === "function") onDegraded({ event });
    };

    return {
        isDistributed: true,

        async start({ conversationId, userId, onExpire }) {
            const key = mapKey(conversationId, userId);
            clearTimer(key);

            let shouldEmit = false;
            try {
                const res = await redisClient.eval(START_TYPING_LUA, {
                    keys: [typingKey(conversationId, userId), throttleKey(conversationId, userId)],
                    arguments: [String(safeExpireMs), String(Math.max(1, safeMinIntervalMs))]
                });
                shouldEmit = Number(res) === 1;
            } catch {
                warnDegraded("start");
                return { shouldEmit: false, degraded: true };
            }

            const timer = setTimeout(async () => {
                expiryTimers.delete(key);
                try {
                    // Only emit stop if another replica did not refresh the typing TTL.
                    const stillTyping = await redisClient.exists(typingKey(conversationId, userId));
                    if (stillTyping) {
                        return;
                    }
                } catch {
                    warnDegraded("expire_check");
                    return;
                }
                if (typeof onExpire === "function") {
                    onExpire({ conversationId, userId });
                }
            }, safeExpireMs + 50);
            if (typeof timer.unref === "function") {
                timer.unref();
            }
            expiryTimers.set(key, timer);

            return { shouldEmit };
        },

        async stop({ conversationId, userId }) {
            clearTimer(mapKey(conversationId, userId));
            try {
                const deleted = await redisClient.del([
                    typingKey(conversationId, userId),
                    throttleKey(conversationId, userId)
                ]);
                return Number(deleted) > 0;
            } catch {
                warnDegraded("stop");
                return false;
            }
        },

        async isTyping({ conversationId, userId }) {
            try {
                return Number(await redisClient.exists(typingKey(conversationId, userId))) === 1;
            } catch {
                warnDegraded("is_typing");
                return false;
            }
        },

        async clearUserConversations({ userId, conversationIds, onStopped }) {
            const list = conversationIds ? [...conversationIds] : [];
            for (const cid of list) {
                const stopped = await this.stop({ conversationId: cid, userId });
                if (stopped && typeof onStopped === "function") {
                    onStopped({ conversationId: cid, userId });
                }
            }
        },

        clearAllTimers() {
            for (const timer of expiryTimers.values()) {
                clearTimeout(timer);
            }
            expiryTimers.clear();
        }
    };
}
