/**
 * Multi-device user presence tracker designed for single-replica in-memory tracking
 * and clean future migration to a shared Redis store.
 */
export function createPresenceTracker(options = {}) {
    const offlineGraceMs = Number.isFinite(options.offlineGraceMs)
        ? Math.max(0, Number(options.offlineGraceMs))
        : 5000;
    const getPresencePrivacy = typeof options.getPresencePrivacy === "function"
        ? options.getPresencePrivacy
        : () => ({ showLastSeen: false });

    const userSockets = new Map();
    const pendingOfflineTimers = new Map();
    const lastSeenMap = new Map();

    const clearPendingOffline = (userId) => {
        const timer = pendingOfflineTimers.get(userId);
        if (timer) {
            clearTimeout(timer);
            pendingOfflineTimers.delete(userId);
        }
    };

    const getLastSeenIfAllowed = (userId) => {
        const privacy = getPresencePrivacy(userId);
        if (privacy?.showLastSeen === true) {
            return lastSeenMap.get(userId) ?? new Date().toISOString();
        }
        return null;
    };

    return {
        getConnectionCount(userId) {
            return userSockets.get(userId)?.size ?? 0;
        },

        isOnline(userId) {
            return (userSockets.get(userId)?.size ?? 0) > 0;
        },

        getOnlineUserIds(candidateUserIds) {
            return candidateUserIds.filter((uid) => this.isOnline(uid));
        },

        getPresencePayload(userId, status) {
            return {
                userId,
                status,
                lastSeenAt: status === "offline" ? getLastSeenIfAllowed(userId) : null
            };
        },

        trackConnect({ userId, socketId }) {
            const cancelledGrace = pendingOfflineTimers.has(userId);
            clearPendingOffline(userId);

            let sockets = userSockets.get(userId);
            const prevCount = sockets ? sockets.size : 0;
            if (!sockets) {
                sockets = new Set();
                userSockets.set(userId, sockets);
            }
            sockets.add(socketId);

            return {
                transitionedOnline: prevCount === 0 && !cancelledGrace,
                reconnectedWithinGrace: prevCount === 0 && cancelledGrace,
                connectionCount: sockets.size
            };
        },

        trackDisconnect({ userId, socketId, onOffline }) {
            const sockets = userSockets.get(userId);
            if (!sockets) {
                return { remainingConnections: 0, scheduledOffline: false };
            }

            sockets.delete(socketId);
            const remaining = sockets.size;
            if (remaining > 0) {
                return { remainingConnections: remaining, scheduledOffline: false };
            }

            userSockets.delete(userId);
            lastSeenMap.set(userId, new Date().toISOString());

            const triggerOffline = () => {
                pendingOfflineTimers.delete(userId);
                if (this.isOnline(userId)) {
                    return;
                }
                if (typeof onOffline === "function") {
                    Promise.resolve(onOffline(this.getPresencePayload(userId, "offline"))).catch(() => {});
                }
            };

            clearPendingOffline(userId);
            if (offlineGraceMs === 0) {
                triggerOffline();
                return { remainingConnections: 0, scheduledOffline: false, emittedImmediately: true };
            }

            const timer = setTimeout(triggerOffline, offlineGraceMs);
            if (typeof timer.unref === "function") {
                timer.unref();
            }
            pendingOfflineTimers.set(userId, timer);

            return { remainingConnections: 0, scheduledOffline: true };
        },

        clearAllTimers() {
            for (const timer of pendingOfflineTimers.values()) {
                clearTimeout(timer);
            }
            pendingOfflineTimers.clear();
            userSockets.clear();
        }
    };
}
