import { randomUUID } from "node:crypto";
import { verifyHex64Key } from "../utils/grpcUtils.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_STATUSES = new Set(["ACTIVE", "SUSPENDED", "DELETED"]);

export class LifecycleError extends Error {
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

export function authorizeLifecycleCaller(call, expectedAuthToGroupKey) {
    const serviceName = getSingleMetadata(call?.metadata, "x-service-name");
    const serviceKey = getSingleMetadata(call?.metadata, "x-service-key");
    if (serviceName !== "auth-user-service" || !verifyHex64Key(serviceKey, expectedAuthToGroupKey)) {
        throw new LifecycleError("UNAUTHENTICATED", "Invalid lifecycle caller credentials");
    }
    return { service: serviceName, requestId: getSingleMetadata(call?.metadata, "x-request-id") || randomUUID() };
}

export function validateLifecycleEvent(payload) {
    if (!payload || typeof payload !== "object") {
        throw new LifecycleError("INVALID_ARGUMENT", "Lifecycle event payload is required");
    }
    const eventId = typeof payload.event_id === "string" ? payload.event_id.trim().toLowerCase() : "";
    const userId = typeof payload.user_id === "string" ? payload.user_id.trim().toLowerCase() : "";
    const status = typeof payload.status === "string" ? payload.status.trim().toUpperCase() : "";
    const version = Number(payload.account_version);
    const occurredAtRaw = typeof payload.occurred_at === "string" ? payload.occurred_at.trim() : "";
    const occurredAtMs = Date.parse(occurredAtRaw);

    if (!UUID_REGEX.test(eventId)) {
        throw new LifecycleError("INVALID_ARGUMENT", "Invalid event_id");
    }
    if (!UUID_REGEX.test(userId)) {
        throw new LifecycleError("INVALID_ARGUMENT", "Invalid user_id");
    }
    if (!VALID_STATUSES.has(status)) {
        throw new LifecycleError("INVALID_ARGUMENT", "Invalid account lifecycle status");
    }
    if (!Number.isSafeInteger(version) || version < 1) {
        throw new LifecycleError("INVALID_ARGUMENT", "Invalid account_version");
    }
    if (!occurredAtRaw || !Number.isFinite(occurredAtMs)) {
        throw new LifecycleError("INVALID_ARGUMENT", "Invalid occurred_at");
    }

    return {
        eventId,
        userId,
        status,
        accountVersion: version,
        occurredAt: new Date(occurredAtMs).toISOString()
    };
}

/**
 * Local implementation of Auth-to-Group account lifecycle notifications per
 * docs/AUTH_LIFECYCLE_NOTIFICATIONS.md (PROPOSAL — NOT wired into proto/group.proto
 * or running servers until owners approve expanding the 22-contract gRPC inventory).
 *
 * Guarantees:
 * - Durable, idempotent event_id tracking with PENDING -> COMPLETED crash-safe ack.
 * - Never grants admission from ACTIVE notifications.
 * - Ignores stale versions only after COMPLETED (drains PENDING safety rows).
 * - Fails closed (UNAVAILABLE) when Auth CheckUserStatus or LiveKit eviction fails.
 * - Does NOT claim 0ms revocation: async outbox/network lag creates a blind window.
 */
export function createLifecycleHandler({ lifecycleStore, statusOf, evictUserCalls }) {
    if (!lifecycleStore || typeof statusOf !== "function" || typeof evictUserCalls !== "function") {
        throw new Error("lifecycleStore, statusOf, and evictUserCalls are required");
    }

    async function completeEviction(event) {
        // Revalidate live account state before acting or acknowledging.
        let account;
        try {
            account = await statusOf(event.userId);
        } catch {
            await lifecycleStore.recordFailure(event.eventId, "AUTH_UNAVAILABLE");
            throw new LifecycleError("UNAVAILABLE", "Account verification unavailable");
        }

        const latestState = await lifecycleStore.getState(event.userId);
        const strictlyNewerReactivated =
            latestState &&
            latestState.last_version > event.accountVersion &&
            latestState.last_status === "ACTIVE" &&
            account?.exists === true &&
            account?.active === true;

        if (!strictlyNewerReactivated && (event.status === "SUSPENDED" || event.status === "DELETED" || account?.active !== true || account?.exists !== true)) {
            try {
                await evictUserCalls(event.userId, event.status);
            } catch {
                await lifecycleStore.recordFailure(event.eventId, "EVICTION_DEFERRED");
                throw new LifecycleError("UNAVAILABLE", "Participant eviction deferred");
            }
        }

        const shouldCleanupMemberships =
            !strictlyNewerReactivated &&
            event.status === "DELETED" &&
            event.membershipCleanupStatus === "PENDING" &&
            typeof lifecycleStore.processDeletedMemberships === "function" &&
            (!latestState || (latestState.last_status === "DELETED" && latestState.last_version <= event.accountVersion));

        if (shouldCleanupMemberships) {
            let cleanupResult;
            try {
                cleanupResult = await lifecycleStore.processDeletedMemberships(event.eventId);
            } catch {
                await lifecycleStore.recordFailure(event.eventId, "MEMBERSHIP_CLEANUP_DEFERRED");
                throw new LifecycleError("UNAVAILABLE", "Membership cleanup deferred");
            }
            const remaining = Number(cleanupResult?.pending_count ?? 0) + Number(cleanupResult?.failed_count ?? 0);
            if (remaining > 0) {
                await lifecycleStore.recordFailure(event.eventId, "MEMBERSHIP_CLEANUP_DEFERRED");
                throw new LifecycleError("UNAVAILABLE", "Membership cleanup deferred");
            }
        }

        await lifecycleStore.markCompleted(event.eventId);
    }

    async function handleEvent(payload) {
        const event = validateLifecycleEvent(payload);

        // Atomic durable upsert BEFORE calling Auth or LiveKit.
        const record = await lifecycleStore.recordIncoming(event);
        const cleanupStatus = record.membership_cleanup_status ?? "NOT_REQUIRED";

        // Idempotent duplicate check ONLY when eviction AND any membership cleanup finished.
        if (record.existed && record.eviction_status === "COMPLETED" && cleanupStatus !== "PENDING") {
            return { accepted: true, duplicate: true, stale: false };
        }

        // Stale check: never downgrade last_status or overwrite newer last_version.
        if (record.stale && record.eviction_status === "COMPLETED") {
            return { accepted: true, duplicate: false, stale: true };
        }

        // ACTIVE events update monotonic version only — never grant admission or remove members.
        if (event.status === "ACTIVE") {
            await lifecycleStore.markCompleted(event.eventId);
            return { accepted: true, duplicate: false, stale: Boolean(record.stale) };
        }

        // PENDING (new or crash-resumed duplicate) MUST complete eviction & eligible DELETED cleanup before ack.
        await completeEviction({
            ...event,
            membershipCleanupStatus: record.stale ? "NOT_REQUIRED" : cleanupStatus
        });
        return { accepted: true, duplicate: false, stale: Boolean(record.stale) };
    }

    async function drainPendingLifecycleEvents(limit = 50) {
        const pending = await lifecycleStore.listPending(limit);
        let completed = 0;
        let deferred = 0;
        for (const row of pending) {
            try {
                await completeEviction({
                    eventId: row.event_id,
                    userId: row.user_id,
                    status: row.status,
                    accountVersion: row.account_version,
                    occurredAt: row.occurred_at,
                    membershipCleanupStatus: row.membership_cleanup_status ?? "NOT_REQUIRED"
                });
                completed += 1;
            } catch {
                deferred += 1;
            }
        }
        return { completed, deferred };
    }

    return { handleEvent, drainPendingLifecycleEvents };
}

/**
 * Supabase-backed durable store for Group migration 017_proposed_account_lifecycle.sql.
 * Uses the atomic record_account_lifecycle_event RPC to serialize per-user version checks.
 */
export function createSupabaseLifecycleStore(dbClient) {
    return {
        async recordIncoming(event) {
            const { data, error } = await dbClient.rpc("record_account_lifecycle_event", {
                p_event_id: event.eventId,
                p_user_id: event.userId,
                p_account_version: event.accountVersion,
                p_status: event.status,
                p_occurred_at: event.occurredAt
            });
            if (error) throw error;
            return data;
        },
        async getState(userId) {
            const { data, error } = await dbClient
                .from("account_lifecycle_state")
                .select("user_id, last_version, last_status, updated_at")
                .eq("user_id", userId)
                .maybeSingle();
            if (error) throw error;
            return data;
        },
        async recordFailure(eventId, errorCode) {
            const { data: existing, error: readErr } = await dbClient
                .from("account_lifecycle_events")
                .select("eviction_attempts")
                .eq("event_id", eventId)
                .maybeSingle();
            if (readErr) throw readErr;
            const attempts = Number(existing?.eviction_attempts ?? 0) + 1;
            const backoffSec = Math.min(2 ** Math.min(attempts - 1, 7) * 5, 300);
            const { error } = await dbClient
                .from("account_lifecycle_events")
                .update({
                    eviction_attempts: attempts,
                    last_error_code: String(errorCode || "EVICTION_DEFERRED").slice(0, 64),
                    next_retry_at: new Date(Date.now() + backoffSec * 1000).toISOString()
                })
                .eq("event_id", eventId)
                .eq("eviction_status", "PENDING");
            if (error) throw error;
        },
        async markCompleted(eventId) {
            const { error } = await dbClient
                .from("account_lifecycle_events")
                .update({
                    eviction_status: "COMPLETED",
                    completed_at: new Date().toISOString(),
                    last_error_code: null
                })
                .eq("event_id", eventId);
            if (error) throw error;
        },
        async processDeletedMemberships(eventId, limit = 100) {
            const { data, error } = await dbClient.rpc("process_deleted_user_memberships", {
                p_event_id: eventId,
                p_limit: limit
            });
            if (error) throw error;
            return data;
        },
        async listPending(limit = 50) {
            const nowIso = new Date().toISOString();
            const res = await dbClient
                .from("account_lifecycle_events")
                .select("event_id, user_id, account_version, status, occurred_at, eviction_status, eviction_attempts, membership_cleanup_status")
                .eq("eviction_status", "PENDING")
                .lte("next_retry_at", nowIso)
                .order("received_at", { ascending: true })
                .limit(limit);
            // Graceful fallback while running against pre-018 migration 017 schema.
            if (res.error && (res.error.code === "42703" || res.error.code === "PGRST204")) {
                const legacy = await dbClient
                    .from("account_lifecycle_events")
                    .select("event_id, user_id, account_version, status, occurred_at, eviction_status, eviction_attempts")
                    .eq("eviction_status", "PENDING")
                    .lte("next_retry_at", nowIso)
                    .order("received_at", { ascending: true })
                    .limit(limit);
                if (legacy.error) throw legacy.error;
                return Array.isArray(legacy.data)
                    ? legacy.data.map((r) => ({ ...r, membership_cleanup_status: "NOT_REQUIRED" }))
                    : [];
            }
            if (res.error) throw res.error;
            return Array.isArray(res.data) ? res.data : [];
        }
    };
}

let activeLifecycleHandler = null;

export function setActiveLifecycleHandler(handler) {
    activeLifecycleHandler = handler ?? null;
}

export function getActiveLifecycleHandler() {
    return activeLifecycleHandler;
}

/**
 * In-memory reference store for isolated tests (production uses migration 017).
 */
export function createInMemoryLifecycleStore(options = {}) {
    const events = new Map();
    const states = new Map();
    const memberships = options.memberships ?? [];
    const membershipJobs = new Map();
    const failCleanupOnce = options.failCleanupOnce ?? null;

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

            let cleanupStatus = "NOT_REQUIRED";
            if (!stale && event.status === "DELETED" && options.memberships) {
                const userRows = memberships.filter((m) => m.user_id === event.userId);
                let memberJobs = 0;
                let ownerJobs = 0;
                for (const m of userRows) {
                    const key = `${event.eventId}:${m.id}`;
                    if (!membershipJobs.has(key)) {
                        const isOwner = m.role === "OWNER";
                        membershipJobs.set(key, {
                            event_id: event.eventId,
                            user_id: m.user_id,
                            group_id: m.group_id,
                            membership_id: m.id,
                            role_at_event: m.role,
                            status: isOwner ? "OWNER_PROTECTED" : "PENDING"
                        });
                        if (isOwner) ownerJobs += 1;
                        else memberJobs += 1;
                    }
                }
                cleanupStatus = memberJobs > 0 ? "PENDING" : ownerJobs > 0 ? "REVIEW_REQUIRED" : "COMPLETED";
            }

            const row = {
                event_id: event.eventId,
                user_id: event.userId,
                account_version: event.accountVersion,
                status: event.status,
                occurred_at: event.occurredAt,
                eviction_status: "PENDING",
                eviction_attempts: 0,
                last_error_code: null,
                membership_cleanup_status: cleanupStatus
            };
            events.set(event.eventId, row);
            return { ...row, existed: false, stale };
        },
        async processDeletedMemberships(eventId) {
            if (typeof failCleanupOnce === "function" && failCleanupOnce(eventId)) {
                throw new Error("simulated cleanup failure");
            }
            const ev = events.get(eventId);
            if (!ev) throw new Error("LIFECYCLE_EVENT_NOT_FOUND");
            let removed = 0;
            let skipped = 0;
            let ownerProtected = 0;
            for (const job of membershipJobs.values()) {
                if (job.event_id !== eventId || job.status !== "PENDING") continue;
                const idx = memberships.findIndex(
                    (m) => m.id === job.membership_id && m.user_id === job.user_id && m.group_id === job.group_id
                );
                if (idx === -1) {
                    job.status = "SKIPPED_NOT_FOUND";
                    skipped += 1;
                } else if (memberships[idx].role === "OWNER") {
                    job.status = "OWNER_PROTECTED";
                    ownerProtected += 1;
                } else {
                    memberships.splice(idx, 1);
                    job.status = "REMOVED";
                    removed += 1;
                }
            }
            const jobsForEv = [...membershipJobs.values()].filter((j) => j.event_id === eventId);
            const hasOwner = jobsForEv.some((j) => j.status === "OWNER_PROTECTED");
            ev.membership_cleanup_status = hasOwner ? "REVIEW_REQUIRED" : "COMPLETED";
            return {
                event_id: eventId,
                membership_cleanup_status: ev.membership_cleanup_status,
                removed_count: removed,
                skipped_count: skipped,
                owner_protected_count: ownerProtected,
                pending_count: 0,
                failed_count: 0
            };
        },
        async getState(userId) {
            return states.get(userId) ?? null;
        },
        async recordFailure(eventId, errorCode) {
            const row = events.get(eventId);
            if (!row) return;
            row.eviction_attempts += 1;
            row.last_error_code = errorCode;
        },
        async markCompleted(eventId) {
            const row = events.get(eventId);
            if (!row) return;
            row.eviction_status = "COMPLETED";
            row.completed_at = new Date().toISOString();
        },
        async listPending(limit = 50) {
            return [...events.values()]
                .filter((r) => r.eviction_status === "PENDING")
                .slice(0, limit)
                .map((r) => ({ ...r }));
        },
        _dump: () => ({
            events: [...events.values()],
            states: [...states.values()],
            membershipJobs: [...membershipJobs.values()],
            memberships: [...memberships]
        })
    };
}
