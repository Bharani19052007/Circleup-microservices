import { randomUUID, timingSafeEqual } from "node:crypto";
import { withRedisTimeout } from "../config/redis.js";
import { isValidUuid, normalizeUuid } from "../utils/errors.js";

const VALID_STATUSES = new Set(["ACTIVE", "SUSPENDED", "DELETED"]);
const HEX64_REGEX = /^[a-fA-F0-9]{64}$/;

export class RevocationError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

function getSingleMetadata(metadata, key) {
    const values = metadata?.get?.(key);
    if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") {
        return null;
    }
    return values[0].trim();
}

function verifyHex64Key(received, expected) {
    if (
        typeof received !== "string" ||
        typeof expected !== "string" ||
        !HEX64_REGEX.test(received) ||
        !HEX64_REGEX.test(expected)
    ) {
        return false;
    }
    return timingSafeEqual(Buffer.from(received, "hex"), Buffer.from(expected, "hex"));
}

export function authorizeMessagingLifecycleCaller(call, expectedKey) {
    const serviceName = getSingleMetadata(call?.metadata, "x-service-name");
    const serviceKey = getSingleMetadata(call?.metadata, "x-service-key");
    if (!serviceName || !serviceKey) {
        throw new RevocationError("UNAUTHENTICATED", "Invalid service credentials");
    }
    if (serviceName !== "auth-user-service") {
        throw new RevocationError("PERMISSION_DENIED", "Service is not authorized to call this method");
    }
    if (!verifyHex64Key(serviceKey, expectedKey)) {
        throw new RevocationError("UNAUTHENTICATED", "Invalid service credentials");
    }
    return {
        service: serviceName,
        requestId: getSingleMetadata(call?.metadata, "x-request-id") || randomUUID()
    };
}

export function validateMessagingLifecycleEvent(payload) {
    if (!payload || typeof payload !== "object") {
        throw new RevocationError("INVALID_ARGUMENT", "Lifecycle event payload is required");
    }
    const eventId = typeof payload.event_id === "string" ? payload.event_id.trim() : "";
    const userId = typeof payload.user_id === "string" ? payload.user_id.trim() : "";
    const status = typeof payload.status === "string" ? payload.status.trim().toUpperCase() : "";
    const version = Number(payload.account_version);
    const occurredAtRaw = typeof payload.occurred_at === "string" ? payload.occurred_at.trim() : "";
    const occurredAtMs = Date.parse(occurredAtRaw);

    if (!isValidUuid(eventId)) throw new RevocationError("INVALID_ARGUMENT", "Invalid event_id");
    if (!isValidUuid(userId)) throw new RevocationError("INVALID_ARGUMENT", "Invalid user_id");
    if (!VALID_STATUSES.has(status)) throw new RevocationError("INVALID_ARGUMENT", "Invalid account lifecycle status");
    if (!Number.isSafeInteger(version) || version < 1) throw new RevocationError("INVALID_ARGUMENT", "Invalid account_version");
    if (!occurredAtRaw || !Number.isFinite(occurredAtMs)) throw new RevocationError("INVALID_ARGUMENT", "Invalid occurred_at");

    return {
        eventId: normalizeUuid(eventId),
        userId: normalizeUuid(userId),
        status,
        accountVersion: version,
        occurredAt: new Date(occurredAtMs).toISOString()
    };
}

/**
 * PostgreSQL-backed lifecycle ledger store for proposed Messaging migration 004
 * (004_proposed_account_lifecycle.sql). Uses messaging_service.record_account_lifecycle_event
 * and explicit parameterized queries with zero DELETE privileges.
 */
export function createPgMessagingLifecycleStore(db) {
    if (!db || typeof db.query !== "function") {
        throw new Error("PostgreSQL pool/client is required for createPgMessagingLifecycleStore");
    }
    return {
        async verifySchemaReady() {
            const res = await db.query(`
                SELECT
                    to_regclass('messaging_service.account_lifecycle_state') IS NOT NULL AS has_state,
                    to_regclass('messaging_service.account_lifecycle_events') IS NOT NULL AS has_events,
                    to_regprocedure('messaging_service.record_account_lifecycle_event(uuid,uuid,bigint,text,timestamptz)') IS NOT NULL AS has_rpc
            `);
            const row = res.rows[0];
            if (!row?.has_state || !row?.has_events || !row?.has_rpc) {
                throw new Error("Messaging migration 004 lifecycle schema is not applied");
            }
        },
        async recordIncoming(event) {
            const res = await db.query(
                `SELECT messaging_service.record_account_lifecycle_event($1, $2, $3, $4, $5) AS res`,
                [event.eventId, event.userId, event.accountVersion, event.status, event.occurredAt]
            );
            return res.rows[0].res;
        },
        async getState(userId) {
            const res = await db.query(
                `SELECT user_id, last_version, last_status, updated_at
                   FROM messaging_service.account_lifecycle_state
                  WHERE user_id = $1`,
                [userId]
            );
            return res.rows[0] ?? null;
        },
        async recordFailure(eventId, errorCode, backoffSeconds = 5) {
            const safeBackoff = Math.min(Math.max(Math.trunc(Number(backoffSeconds) || 5), 1), 3600);
            await db.query(
                `UPDATE messaging_service.account_lifecycle_events
                    SET revocation_attempts = revocation_attempts + 1,
                        last_error_code = left($2, 64),
                        next_retry_at = now() + make_interval(secs => $3)
                  WHERE event_id = $1
                    AND revocation_status = 'PENDING'`,
                [eventId, String(errorCode || "REVOCATION_DEFERRED"), safeBackoff]
            );
        },
        async markCompleted(eventId) {
            await db.query(
                `UPDATE messaging_service.account_lifecycle_events
                    SET revocation_status = 'COMPLETED',
                        completed_at = now(),
                        last_error_code = NULL
                  WHERE event_id = $1
                    AND revocation_status = 'PENDING'`,
                [eventId]
            );
        },
        async listPending(limit = 50) {
            const safeLimit = Math.min(Math.max(Math.trunc(Number(limit) || 50), 1), 200);
            const res = await db.query(
                `SELECT event_id, user_id, account_version, status, occurred_at, revocation_attempts
                   FROM messaging_service.account_lifecycle_events
                  WHERE revocation_status = 'PENDING'
                    AND next_retry_at <= now()
                  ORDER BY received_at, event_id
                  LIMIT $1`,
                [safeLimit]
            );
            return res.rows;
        }
    };
}

/**
 * In-memory reference store for isolated tests (shared deployment uses proposed migration 004).
 */
export function createInMemoryMessagingLifecycleStore() {
    const events = new Map();
    const states = new Map();

    return {
        async recordIncoming(event) {
            const existing = events.get(event.eventId);
            const curState = states.get(event.userId);
            const stale = Boolean(curState && event.accountVersion < curState.last_version);
            if (existing) {
                return { ...existing, existed: true, stale };
            }
            if (!stale) {
                states.set(event.userId, {
                    user_id: event.userId,
                    last_version: event.accountVersion,
                    last_status: event.status,
                    updated_at: new Date().toISOString()
                });
            }
            const row = {
                event_id: event.eventId,
                user_id: event.userId,
                account_version: event.accountVersion,
                status: event.status,
                occurred_at: event.occurredAt,
                revocation_status: "PENDING",
                revocation_attempts: 0,
                last_error_code: null
            };
            events.set(event.eventId, row);
            return { ...row, existed: false, stale };
        },
        async getState(userId) {
            return states.get(userId) ?? null;
        },
        async recordFailure(eventId, errorCode) {
            const row = events.get(eventId);
            if (!row) return;
            row.revocation_attempts += 1;
            row.last_error_code = String(errorCode || "REVOCATION_DEFERRED").slice(0, 64);
        },
        async markCompleted(eventId) {
            const row = events.get(eventId);
            if (!row) return;
            row.revocation_status = "COMPLETED";
            row.completed_at = new Date().toISOString();
            row.last_error_code = null;
        },
        async listPending(limit = 50) {
            return [...events.values()]
                .filter((r) => r.revocation_status === "PENDING")
                .slice(0, limit)
                .map((r) => ({ ...r }));
        }
    };
}

/**
 * Durable Auth-to-Messaging account revocation handler.
 * Redis Pub/Sub is NOT treated as the durability guarantee: PostgreSQL lifecycleStore
 * records PENDING -> COMPLETED state across retries and crashes; Redis only distributes
 * fast revocation markers + Socket.IO multi-instance disconnects.
 * Does NOT claim zero-delay revocation (async Auth outbox + network lag remain bounded).
 */
export function createMessagingAccountRevocation({
    lifecycleStore,
    statusOf,
    disconnectUserSockets = async () => {},
    redisClient = null,
    prefix = "cu:msg:",
    commandTimeoutMs = 2_500,
    revokedMarkerTtlSec = 86_400
} = {}) {
    if (!lifecycleStore || typeof statusOf !== "function") {
        throw new Error("lifecycleStore and statusOf are required");
    }

    const localRevoked = new Map(); // userId -> { status, version }
    const markerKey = (userId) => `${prefix}revoked:${userId}`;

    async function setRevokedMarker(userId, status, version) {
        localRevoked.set(userId, { status, version });
        if (redisClient) {
            await withRedisTimeout(
                redisClient.set(markerKey(userId), JSON.stringify({ status, version }), { EX: revokedMarkerTtlSec }),
                commandTimeoutMs
            );
        }
    }

    async function clearRevokedMarker(userId) {
        localRevoked.delete(userId);
        if (redisClient) {
            await withRedisTimeout(redisClient.del(markerKey(userId)), commandTimeoutMs);
        }
    }

    async function applyEventEffect(event) {
        let account;
        try {
            account = await statusOf(event.userId);
        } catch {
            await lifecycleStore.recordFailure(event.eventId, "AUTH_UNAVAILABLE");
            throw new RevocationError("UNAVAILABLE", "Account verification unavailable");
        }

        const latestState = await lifecycleStore.getState(event.userId);
        const strictlyNewerReactivated =
            latestState &&
            latestState.last_version > event.accountVersion &&
            latestState.last_status === "ACTIVE" &&
            account?.exists === true &&
            account?.active === true;

        if (event.status === "ACTIVE") {
            // Only lift revocation when event is current AND live Auth confirms active.
            if (!latestState || event.accountVersion >= latestState.last_version) {
                if (account?.exists === true && account?.active === true) {
                    try {
                        await clearRevokedMarker(event.userId);
                    } catch {
                        await lifecycleStore.recordFailure(event.eventId, "MARKER_CLEAR_FAILED");
                        throw new RevocationError("UNAVAILABLE", "Revocation clear deferred");
                    }
                }
            }
            await lifecycleStore.markCompleted(event.eventId);
            return;
        }

        if (!strictlyNewerReactivated) {
            try {
                await setRevokedMarker(event.userId, event.status, event.accountVersion);
                await disconnectUserSockets(event.userId, event.status);
            } catch {
                await lifecycleStore.recordFailure(event.eventId, "REVOCATION_DEFERRED");
                throw new RevocationError("UNAVAILABLE", "Session revocation deferred");
            }
        }

        await lifecycleStore.markCompleted(event.eventId);
    }

    async function handleEvent(payload) {
        const event = validateMessagingLifecycleEvent(payload);
        let record;
        try {
            record = await lifecycleStore.recordIncoming(event);
        } catch {
            throw new RevocationError("UNAVAILABLE", "Lifecycle ledger unavailable");
        }

        if (record.existed && record.revocation_status === "COMPLETED") {
            return { accepted: true, duplicate: true, stale: false };
        }
        if (record.stale && record.revocation_status === "COMPLETED") {
            return { accepted: true, duplicate: false, stale: true };
        }

        // Ignore stale ACTIVE event even if previously uncompleted (never restore revoked access).
        if (record.stale && event.status === "ACTIVE") {
            await lifecycleStore.markCompleted(event.eventId);
            return { accepted: true, duplicate: false, stale: true };
        }

        await applyEventEffect(event);
        return { accepted: true, duplicate: false, stale: Boolean(record.stale) };
    }

    async function isUserRevoked(userId) {
        const uid = normalizeUuid(userId);
        if (redisClient) {
            // Fail closed (throw) on Redis error so protected checks never silently bypass revocation.
            const raw = await withRedisTimeout(redisClient.get(markerKey(uid)), commandTimeoutMs);
            if (raw) {
                return true;
            }
        }
        const state = await lifecycleStore.getState(uid);
        if (state && state.last_status !== "ACTIVE") {
            localRevoked.set(uid, { status: state.last_status, version: state.last_version });
            return true;
        }
        // Clear any stale replica-local marker once authoritative state confirms ACTIVE.
        localRevoked.delete(uid);
        return false;
    }

    async function drainPendingRevocations(limit = 50) {
        const pending = await lifecycleStore.listPending(limit);
        let completed = 0;
        let deferred = 0;
        for (const row of pending) {
            try {
                await applyEventEffect({
                    eventId: row.event_id,
                    userId: row.user_id,
                    status: row.status,
                    accountVersion: Number(row.account_version),
                    occurredAt: row.occurred_at
                });
                completed += 1;
            } catch {
                deferred += 1;
            }
        }
        return { completed, deferred };
    }

    return {
        handleEvent,
        isUserRevoked,
        drainPendingRevocations
    };
}
