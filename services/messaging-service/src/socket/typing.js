/**
 * Ephemeral in-memory typing indicator tracker with automatic expiry and disconnect cleanup.
 * Typing indicators are never persisted in PostgreSQL.
 */
export function createTypingTracker(options = {}) {
    const expireMs = Number.isFinite(options.expireMs)
        ? Math.max(200, Number(options.expireMs))
        : 5000;
    const minEmitIntervalMs = Number.isFinite(options.minEmitIntervalMs)
        ? Math.max(0, Number(options.minEmitIntervalMs))
        : 1000;

    // key = `${conversationId}:${userId}` -> { timer, lastEmittedAt, conversationId, userId }
    const active = new Map();

    const makeKey = (conversationId, userId) => `${conversationId}:${userId}`;

    return {
        start({ conversationId, userId, onExpire }) {
            const key = makeKey(conversationId, userId);
            const now = Date.now();
            const existing = active.get(key);

            if (existing?.timer) {
                clearTimeout(existing.timer);
            }

            const shouldEmit = !existing || (now - existing.lastEmittedAt) >= minEmitIntervalMs;
            const timer = setTimeout(() => {
                active.delete(key);
                if (typeof onExpire === "function") {
                    onExpire({ conversationId, userId });
                }
            }, expireMs);
            if (typeof timer.unref === "function") {
                timer.unref();
            }

            active.set(key, {
                conversationId,
                userId,
                timer,
                lastEmittedAt: shouldEmit ? now : existing.lastEmittedAt
            });

            return { shouldEmit };
        },

        stop({ conversationId, userId }) {
            const key = makeKey(conversationId, userId);
            const existing = active.get(key);
            if (!existing) {
                return false;
            }
            if (existing.timer) {
                clearTimeout(existing.timer);
            }
            active.delete(key);
            return true;
        },

        isTyping({ conversationId, userId }) {
            return active.has(makeKey(conversationId, userId));
        },

        clearUserConversations({ userId, conversationIds, onStopped }) {
            const targetIds = conversationIds ? new Set(conversationIds) : null;
            for (const [key, entry] of active.entries()) {
                if (entry.userId !== userId) {
                    continue;
                }
                if (targetIds && !targetIds.has(entry.conversationId)) {
                    continue;
                }
                if (entry.timer) {
                    clearTimeout(entry.timer);
                }
                active.delete(key);
                if (typeof onStopped === "function") {
                    onStopped({ conversationId: entry.conversationId, userId });
                }
            }
        },

        clearAllTimers() {
            for (const entry of active.values()) {
                if (entry.timer) {
                    clearTimeout(entry.timer);
                }
            }
            active.clear();
        }
    };
}
