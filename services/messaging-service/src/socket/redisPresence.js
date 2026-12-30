import { randomUUID } from "node:crypto";

const DEFAULT_CONNECTION_TTL_MS = 45_000;
const DEFAULT_LAST_SEEN_TTL_SEC = 86_400;

const CONNECT_LUA = `
local userHash = KEYS[1]
local graceKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local socketId = ARGV[2]
local memberVal = ARGV[3]
local hashTtlSec = tonumber(ARGV[4])

local all = redis.call('HGETALL', userHash)
local prevCount = 0
for i = 1, #all, 2 do
    local k = all[i]
    local v = all[i + 1]
    local sep = string.find(v, ':')
    local exp = tonumber(sep and string.sub(v, 1, sep - 1) or v) or 0
    if exp <= nowMs then
        redis.call('HDEL', userHash, k)
    else
        prevCount = prevCount + 1
    end
end

local cancelledGrace = redis.call('EXISTS', graceKey)
if cancelledGrace == 1 then
    redis.call('DEL', graceKey)
end

local existed = redis.call('HEXISTS', userHash, socketId)
redis.call('HSET', userHash, socketId, memberVal)
redis.call('EXPIRE', userHash, hashTtlSec)
local newCount = prevCount + (existed == 1 and 0 or 1)
return { prevCount, cancelledGrace, newCount }
`;

const HEARTBEAT_LUA = `
local userHash = KEYS[1]
local nowMs = tonumber(ARGV[1])
local socketId = ARGV[2]
local memberVal = ARGV[3]
local hashTtlSec = tonumber(ARGV[4])

local all = redis.call('HGETALL', userHash)
local found = 0
local liveCount = 0
for i = 1, #all, 2 do
    local k = all[i]
    local v = all[i + 1]
    local sep = string.find(v, ':')
    local exp = tonumber(sep and string.sub(v, 1, sep - 1) or v) or 0
    if k == socketId then
        redis.call('HSET', userHash, socketId, memberVal)
        found = 1
        liveCount = liveCount + 1
    elseif exp <= nowMs then
        redis.call('HDEL', userHash, k)
    else
        liveCount = liveCount + 1
    end
end
if liveCount > 0 then
    redis.call('EXPIRE', userHash, hashTtlSec)
else
    redis.call('DEL', userHash)
end
return { found, liveCount }
`;

const DISCONNECT_LUA = `
local userHash = KEYS[1]
local lastSeenKey = KEYS[2]
local graceKey = KEYS[3]
local nowMs = tonumber(ARGV[1])
local socketId = ARGV[2]
local lastSeenIso = ARGV[3]
local graceMs = tonumber(ARGV[4])
local graceToken = ARGV[5]
local lastSeenTtlSec = tonumber(ARGV[6])

redis.call('HDEL', userHash, socketId)
local all = redis.call('HGETALL', userHash)
local remaining = 0
for i = 1, #all, 2 do
    local k = all[i]
    local v = all[i + 1]
    local sep = string.find(v, ':')
    local exp = tonumber(sep and string.sub(v, 1, sep - 1) or v) or 0
    if exp <= nowMs then
        redis.call('HDEL', userHash, k)
    else
        remaining = remaining + 1
    end
end

if remaining > 0 then
    return { remaining, 0 }
end

redis.call('DEL', userHash)
redis.call('SET', lastSeenKey, lastSeenIso, 'EX', lastSeenTtlSec)
if graceMs > 0 then
    redis.call('SET', graceKey, graceToken, 'PX', graceMs)
    return { 0, 1 }
end
redis.call('DEL', graceKey)
return { 0, 2 }
`;

const FINALIZE_OFFLINE_LUA = `
local userHash = KEYS[1]
local graceKey = KEYS[2]
local nowMs = tonumber(ARGV[1])
local graceToken = ARGV[2]

if graceToken ~= '' then
    local current = redis.call('GET', graceKey)
    if current ~= graceToken then
        return 0
    end
end

local all = redis.call('HGETALL', userHash)
local liveCount = 0
for i = 1, #all, 2 do
    local k = all[i]
    local v = all[i + 1]
    local sep = string.find(v, ':')
    local exp = tonumber(sep and string.sub(v, 1, sep - 1) or v) or 0
    if exp <= nowMs then
        redis.call('HDEL', userHash, k)
    else
        liveCount = liveCount + 1
    end
end

if liveCount > 0 then
    redis.call('DEL', graceKey)
    return 0
end

redis.call('DEL', graceKey)
redis.call('DEL', userHash)
return 1
`;

const COUNT_LIVE_LUA = `
local userHash = KEYS[1]
local nowMs = tonumber(ARGV[1])
local all = redis.call('HGETALL', userHash)
local liveCount = 0
for i = 1, #all, 2 do
    local k = all[i]
    local v = all[i + 1]
    local sep = string.find(v, ':')
    local exp = tonumber(sep and string.sub(v, 1, sep - 1) or v) or 0
    if exp <= nowMs then
        redis.call('HDEL', userHash, k)
    else
        liveCount = liveCount + 1
    end
end
if liveCount == 0 then
    redis.call('DEL', userHash)
end
return liveCount
`;

/**
 * Redis-backed distributed presence tracker.
 * Stores per-socket expiry timestamps inside a per-user Redis HASH (NOT one TTL for all sockets)
 * so each device/socket maintains independent liveness across replicas and hard restarts.
 */
export function createRedisPresenceTracker({
    redisClient,
    prefix = "cu:msg:",
    instanceId = randomUUID().slice(0, 8),
    offlineGraceMs = 5_000,
    connectionTtlMs = DEFAULT_CONNECTION_TTL_MS,
    heartbeatIntervalMs = null,
    lastSeenTtlSec = DEFAULT_LAST_SEEN_TTL_SEC,
    getPresencePrivacy = () => ({ showLastSeen: false }),
    onDegraded = null
} = {}) {
    if (!redisClient) {
        throw new Error("redisClient is required for createRedisPresenceTracker");
    }

    const safeGraceMs = Number.isFinite(offlineGraceMs) ? Math.max(0, Math.trunc(offlineGraceMs)) : 5_000;
    const safeConnTtlMs = Number.isFinite(connectionTtlMs) ? Math.max(2_000, Math.trunc(connectionTtlMs)) : DEFAULT_CONNECTION_TTL_MS;
    const safeHeartbeatMs = Number.isFinite(heartbeatIntervalMs) && heartbeatIntervalMs > 0
        ? Math.max(500, Math.trunc(heartbeatIntervalMs))
        : Math.max(1_000, Math.floor(safeConnTtlMs / 2));
    const hashTtlSec = Math.max(60, Math.ceil(safeConnTtlMs / 1000) + 60);

    // Local ownership index strictly for heartbeats & shutdown cleanup
    const ownedSockets = new Map(); // socketId -> userId
    const localGraceTimers = new Map(); // userId -> timer
    const localLastSeen = new Map();

    const userHashKey = (userId) => `${prefix}presence:user:${userId}`;
    const lastSeenKey = (userId) => `${prefix}presence:last_seen:${userId}`;
    const graceKey = (userId) => `${prefix}presence:grace:${userId}`;

    const clearLocalGrace = (userId) => {
        const t = localGraceTimers.get(userId);
        if (t) {
            clearTimeout(t);
            localGraceTimers.delete(userId);
        }
    };

    const getLocalCount = (userId) => {
        let count = 0;
        for (const uid of ownedSockets.values()) {
            if (uid === userId) count += 1;
        }
        return count;
    };

    const warnDegraded = (event) => {
        if (typeof onDegraded === "function") onDegraded({ event });
    };

    const heartbeatTimer = setInterval(() => {
        if (ownedSockets.size === 0 || !redisClient.isReady) {
            return;
        }
        const nowMs = Date.now();
        const expiresAt = nowMs + safeConnTtlMs;
        const memberVal = `${expiresAt}:${instanceId}`;
        for (const [socketId, userId] of ownedSockets.entries()) {
            redisClient.eval(HEARTBEAT_LUA, {
                keys: [userHashKey(userId)],
                arguments: [String(nowMs), socketId, memberVal, String(hashTtlSec)]
            }).catch(() => warnDegraded("heartbeat"));
        }
    }, safeHeartbeatMs);
    if (typeof heartbeatTimer.unref === "function") {
        heartbeatTimer.unref();
    }

    const getLastSeenIfAllowed = async (userId) => {
        const privacy = getPresencePrivacy(userId);
        if (privacy?.showLastSeen !== true) {
            return null;
        }
        try {
            const val = await redisClient.get(lastSeenKey(userId));
            return val || localLastSeen.get(userId) || new Date().toISOString();
        } catch {
            return localLastSeen.get(userId) ?? new Date().toISOString();
        }
    };

    return {
        isDistributed: true,

        async getConnectionCount(userId) {
            try {
                const res = await redisClient.eval(COUNT_LIVE_LUA, {
                    keys: [userHashKey(userId)],
                    arguments: [String(Date.now())]
                });
                return Number(res) || 0;
            } catch {
                warnDegraded("count");
                return getLocalCount(userId);
            }
        },

        async isOnline(userId) {
            return (await this.getConnectionCount(userId)) > 0;
        },

        async getOnlineUserIds(candidateUserIds) {
            const unique = [...new Set(candidateUserIds)];
            const results = await Promise.all(
                unique.map(async (uid) => ((await this.isOnline(uid)) ? uid : null))
            );
            return results.filter(Boolean);
        },

        async getPresencePayload(userId, status) {
            return {
                userId,
                status,
                lastSeenAt: status === "offline" ? await getLastSeenIfAllowed(userId) : null
            };
        },

        async trackConnect({ userId, socketId }) {
            clearLocalGrace(userId);
            ownedSockets.set(socketId, userId);
            const nowMs = Date.now();
            const memberVal = `${nowMs + safeConnTtlMs}:${instanceId}`;

            try {
                const [prevCount, cancelledGrace, newCount] = await redisClient.eval(CONNECT_LUA, {
                    keys: [userHashKey(userId), graceKey(userId)],
                    arguments: [String(nowMs), socketId, memberVal, String(hashTtlSec)]
                });
                return {
                    transitionedOnline: Number(prevCount) === 0 && Number(cancelledGrace) === 0,
                    reconnectedWithinGrace: Number(prevCount) === 0 && Number(cancelledGrace) === 1,
                    connectionCount: Number(newCount)
                };
            } catch {
                warnDegraded("connect");
                const localCount = getLocalCount(userId);
                return {
                    transitionedOnline: localCount === 1,
                    reconnectedWithinGrace: false,
                    connectionCount: localCount,
                    degraded: true
                };
            }
        },

        async refreshSocket({ userId, socketId }) {
            const nowMs = Date.now();
            const memberVal = `${nowMs + safeConnTtlMs}:${instanceId}`;
            try {
                const [found, liveCount] = await redisClient.eval(HEARTBEAT_LUA, {
                    keys: [userHashKey(userId)],
                    arguments: [String(nowMs), socketId, memberVal, String(hashTtlSec)]
                });
                return { found: Number(found) === 1, liveCount: Number(liveCount) };
            } catch {
                warnDegraded("refresh");
                return { found: ownedSockets.has(socketId), liveCount: getLocalCount(userId), degraded: true };
            }
        },

        async trackDisconnect({ userId, socketId, onOffline }) {
            ownedSockets.delete(socketId);
            const nowMs = Date.now();
            const lastSeenIso = new Date(nowMs).toISOString();
            localLastSeen.set(userId, lastSeenIso);
            const graceToken = `${instanceId}:${randomUUID()}`;

            let remaining = 0;
            let action = 2;
            try {
                const res = await redisClient.eval(DISCONNECT_LUA, {
                    keys: [userHashKey(userId), lastSeenKey(userId), graceKey(userId)],
                    arguments: [
                        String(nowMs),
                        socketId,
                        lastSeenIso,
                        String(safeGraceMs),
                        graceToken,
                        String(lastSeenTtlSec)
                    ]
                });
                remaining = Number(res[0]);
                action = Number(res[1]);
            } catch {
                warnDegraded("disconnect");
                remaining = getLocalCount(userId);
                action = remaining > 0 ? 0 : (safeGraceMs > 0 ? 1 : 2);
            }

            if (remaining > 0) {
                return { remainingConnections: remaining, scheduledOffline: false };
            }

            const finalize = async () => {
                localGraceTimers.delete(userId);
                try {
                    const shouldEmit = await redisClient.eval(FINALIZE_OFFLINE_LUA, {
                        keys: [userHashKey(userId), graceKey(userId)],
                        arguments: [String(Date.now()), safeGraceMs > 0 ? graceToken : ""]
                    });
                    if (Number(shouldEmit) !== 1) {
                        return;
                    }
                } catch {
                    warnDegraded("finalize_offline");
                    if (getLocalCount(userId) > 0) {
                        return;
                    }
                }
                if (typeof onOffline === "function") {
                    const payload = await this.getPresencePayload(userId, "offline");
                    await Promise.resolve(onOffline(payload)).catch(() => {});
                }
            };

            clearLocalGrace(userId);
            if (action === 2 || safeGraceMs === 0) {
                await finalize();
                return { remainingConnections: 0, scheduledOffline: false, emittedImmediately: true };
            }

            const timer = setTimeout(() => { void finalize(); }, safeGraceMs);
            if (typeof timer.unref === "function") {
                timer.unref();
            }
            localGraceTimers.set(userId, timer);
            return { remainingConnections: 0, scheduledOffline: true };
        },

        async cleanupOwnedSockets() {
            const entries = [...ownedSockets.entries()];
            ownedSockets.clear();
            if (!redisClient.isReady || entries.length === 0) {
                return;
            }
            const nowMs = Date.now();
            await Promise.allSettled(
                entries.map(([socketId, userId]) =>
                    redisClient.hDel(userHashKey(userId), socketId).catch(() => {})
                        .then(() => redisClient.eval(COUNT_LIVE_LUA, {
                            keys: [userHashKey(userId)],
                            arguments: [String(nowMs)]
                        }).catch(() => {}))
                )
            );
        },

        clearAllTimers() {
            clearInterval(heartbeatTimer);
            for (const timer of localGraceTimers.values()) {
                clearTimeout(timer);
            }
            localGraceTimers.clear();
            ownedSockets.clear();
        }
    };
}
