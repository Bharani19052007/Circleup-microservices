import supabase from "../config/supabase.js";
import { notifyAccountLifecycle } from "../grpc/client/group.client.js";
import { notifyExpenseAccountLifecycle } from "../grpc/client/expense.client.js";
import { notifyPaymentAccountLifecycle } from "../grpc/client/payment.client.js";
import { notifyNotificationLifecycle } from "../grpc/client/notification.client.js";
import { notifyMessagingAccountLifecycle } from "../grpc/client/messaging.client.js";
import { stopUserLocationSharing } from "../grpc/client/location.client.js";

const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_LEASE_SECONDS = 30;
const DEFAULT_POLL_INTERVAL_MS = 2000;
const MAX_BACKOFF_SECONDS = 300;
const NON_RETRYABLE_ERROR_CODES = new Set([
    "INVALID_EVENT_ID",
    "INVALID_USER_ID",
    "INVALID_LIFECYCLE_STATUS",
    "INVALID_ACCOUNT_VERSION",
    "INVALID_OCCURRED_AT",
    "GROUP_INVALID_ARGUMENT",
    "MESSAGING_INVALID_ARGUMENT",
    "EXPENSE_INVALID_ARGUMENT",
    "PAYMENT_INVALID_ARGUMENT",
    "INVALID_STOP_REASON"
]);

function computeBackoffSeconds(attempts, baseSeconds = 2, maxSeconds = MAX_BACKOFF_SECONDS) {
    const exp = Math.min(Math.max(0, Number(attempts) - 1), 8);
    return Math.min(baseSeconds * (2 ** exp), maxSeconds);
}

/**
 * Legacy single-destination Supabase adapter (retained for backward compatibility).
 */
export function createSupabaseOutboxStore(dbClient = supabase) {
    return {
        async claim(limit = DEFAULT_BATCH_SIZE, leaseSeconds = DEFAULT_LEASE_SECONDS) {
            const { data, error } = await dbClient.rpc("claim_account_lifecycle_outbox", {
                p_limit: limit,
                p_lease_seconds: leaseSeconds
            });
            if (error) throw error;
            return Array.isArray(data) ? data : [];
        },
        async markDelivered(eventId) {
            const { error } = await dbClient.rpc("mark_account_lifecycle_delivered", {
                p_event_id: eventId
            });
            if (error) throw error;
        },
        async markFailed(eventId, errorCode, backoffSeconds) {
            const { error } = await dbClient.rpc("mark_account_lifecycle_failed", {
                p_event_id: eventId,
                p_error_code: String(errorCode || "DELIVERY_FAILED").slice(0, 64),
                p_backoff_seconds: backoffSeconds
            });
            if (error) throw error;
        }
    };
}

/**
 * Per-destination durable Supabase outbox adapter for Auth migration 003
 * (account_lifecycle_deliveries). Each destination tracks independent lease, retry,
 * error code, and terminal completion status.
 */
export function createSupabaseDestinationOutboxStore(dbClient = supabase) {
    return {
        async claimForDestination(destination, limit = DEFAULT_BATCH_SIZE, leaseSeconds = DEFAULT_LEASE_SECONDS) {
            const { data, error } = await dbClient.rpc("claim_account_lifecycle_deliveries", {
                p_destination: destination,
                p_limit: limit,
                p_lease_seconds: leaseSeconds
            });
            if (error) throw error;
            return Array.isArray(data) ? data : [];
        },
        async markSucceeded(eventId, destination, leaseToken = null) {
            const { data, error } = await dbClient.rpc("mark_account_lifecycle_delivery_succeeded", {
                p_event_id: eventId,
                p_destination: destination,
                p_lease_token: leaseToken
            });
            if (error) throw error;
            return data === true;
        },
        async markFailed(eventId, destination, errorCode, backoffSeconds, terminal = false, leaseToken = null) {
            const { error } = await dbClient.rpc("mark_account_lifecycle_delivery_failed", {
                p_event_id: eventId,
                p_destination: destination,
                p_error_code: String(errorCode || "DELIVERY_FAILED").slice(0, 64),
                p_backoff_seconds: backoffSeconds,
                p_terminal: Boolean(terminal),
                p_lease_token: leaseToken
            });
            if (error) throw error;
        }
    };
}

/**
 * Optional Auth-to-Location adapter using existing idempotent StopUserLocationSharing.
 * Never restarts location sharing on ACTIVE restoration events.
 */
export function createLocationLifecycleSender(stopFn = stopUserLocationSharing) {
    return async (event, options = {}) => {
        if (event.status === "ACTIVE") {
            return { accepted: true, duplicate: false, stale: false, skipped: "RESTORE_NO_AUTO_RESTART" };
        }
        const reason = event.status === "DELETED" ? "ACCOUNT_DELETION" : "ACCOUNT_SUSPENSION";
        const res = await stopFn(event.user_id, reason, { requestId: options.requestId || event.event_id });
        return { accepted: Boolean(res?.success === true), duplicate: false, stale: false };
    };
}

export function buildDefaultDestinations(env = process.env, senders = {}) {
    const destinations = [];
    const groupEnabled = (env.AUTH_LIFECYCLE_GROUP_ENABLED ?? "true").trim().toLowerCase() === "true";
    const messagingEnabled = (env.AUTH_LIFECYCLE_MESSAGING_ENABLED ?? "false").trim().toLowerCase() === "true";
    const locationEnabled = (env.AUTH_LIFECYCLE_LOCATION_ENABLED ?? "false").trim().toLowerCase() === "true";

    if (groupEnabled) {
        destinations.push({ name: "group", send: senders.group ?? notifyAccountLifecycle });
    }
    if (messagingEnabled) {
        destinations.push({ name: "messaging", send: senders.messaging ?? notifyMessagingAccountLifecycle });
    }
    if (env.AUTH_LIFECYCLE_EXPENSE_ENABLED?.trim().toLowerCase() === "true") {
        destinations.push({ name: "expense", send: senders.expense ?? notifyExpenseAccountLifecycle });
    }
    if (env.AUTH_LIFECYCLE_PAYMENT_ENABLED?.trim().toLowerCase() === "true") {
        destinations.push({ name: "payment", send: senders.payment ?? notifyPaymentAccountLifecycle });
    }
    if (locationEnabled) {
        destinations.push({ name: "location", send: senders.location ?? createLocationLifecycleSender() });
    }
    if (env.AUTH_LIFECYCLE_NOTIFICATION_ENABLED === "true") {
        destinations.push({ name: "notification", send: senders.notification ?? notifyNotificationLifecycle });
    }
    return destinations;
}

/**
 * Durable outbox dispatcher supporting independent per-destination delivery (preferred)
 * and legacy single-destination stores (backward compatible).
 *
 * Asynchronous delivery always leaves a bounded pre-notification blind window between
 * DB commit and downstream revocation; Group and Messaging also verify CheckUserStatus
 * on token issuance, REST requests, and WebSocket handshakes/refreshes.
 */
export function createLifecycleOutboxDispatcher({
    outboxStore = null,
    destinations = null,
    sendLifecycleEvent = notifyAccountLifecycle,
    batchSize = DEFAULT_BATCH_SIZE,
    leaseSeconds = DEFAULT_LEASE_SECONDS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    baseBackoffSeconds = 2,
    maxBackoffSeconds = MAX_BACKOFF_SECONDS
} = {}) {
    const isPerDestination = Boolean(
        Array.isArray(destinations) ||
        typeof outboxStore?.claimForDestination === "function" ||
        !outboxStore
    );

    const store = outboxStore ?? createSupabaseDestinationOutboxStore();
    const targetDestinations = Array.isArray(destinations)
        ? destinations
        : buildDefaultDestinations();

    let timer = null;
    let inflight = null;

    async function drainPerDestinationOnce() {
        let claimedTotal = 0;
        let deliveredTotal = 0;
        let deferredTotal = 0;
        const byDestination = {};

        for (const dest of targetDestinations) {
            const rows = await store.claimForDestination(dest.name, batchSize, leaseSeconds);
            let delivered = 0;
            let deferred = 0;

            for (const row of rows) {
                try {
                    const res = await dest.send(
                        {
                            event_id: row.event_id,
                            user_id: row.user_id,
                            status: row.status,
                            account_version: Number(row.account_version),
                            occurred_at: row.occurred_at instanceof Date
                                ? row.occurred_at.toISOString()
                                : row.occurred_at
                        },
                        { requestId: row.event_id }
                    );
                    if (res?.accepted !== true) {
                        throw Object.assign(new Error("Lifecycle event not accepted"), { code: "NOT_ACCEPTED" });
                    }
                    const marked = await store.markSucceeded(row.event_id, dest.name, row.lease_token ?? null);
                    if (marked === false) deferred += 1;
                    else delivered += 1;
                } catch (error) {
                    const errorCode = error?.code || error?.name || "DELIVERY_FAILED";
                    const terminal = NON_RETRYABLE_ERROR_CODES.has(errorCode);
                    const backoff = computeBackoffSeconds(row.attempts, baseBackoffSeconds, maxBackoffSeconds);
                    await store.markFailed(row.event_id, dest.name, errorCode, backoff, terminal, row.lease_token ?? null).catch(() => {});
                    deferred += 1;
                }
            }

            claimedTotal += rows.length;
            deliveredTotal += delivered;
            deferredTotal += deferred;
            byDestination[dest.name] = { claimed: rows.length, delivered, deferred };
        }

        return { claimed: claimedTotal, delivered: deliveredTotal, deferred: deferredTotal, byDestination };
    }

    async function drainLegacyOnce() {
        const claimed = await store.claim(batchSize, leaseSeconds);
        let delivered = 0;
        let deferred = 0;

        for (const row of claimed) {
            try {
                const res = await sendLifecycleEvent(
                    {
                        event_id: row.event_id,
                        user_id: row.user_id,
                        status: row.status,
                        account_version: Number(row.account_version),
                        occurred_at: row.occurred_at instanceof Date
                            ? row.occurred_at.toISOString()
                            : row.occurred_at
                    },
                    { requestId: row.event_id }
                );
                if (res?.accepted !== true) {
                    throw Object.assign(new Error("Lifecycle event not accepted"), { code: "NOT_ACCEPTED" });
                }
                await store.markDelivered(row.event_id);
                delivered += 1;
            } catch (error) {
                const errorCode = error?.code || error?.name || "DELIVERY_FAILED";
                const backoff = computeBackoffSeconds(row.attempts, baseBackoffSeconds, maxBackoffSeconds);
                await store.markFailed(row.event_id, errorCode, backoff).catch(() => {});
                deferred += 1;
            }
        }

        return { claimed: claimed.length, delivered, deferred };
    }

    function drainOnce() {
        return isPerDestination && typeof store.claimForDestination === "function"
            ? drainPerDestinationOnce()
            : drainLegacyOnce();
    }

    function tick() {
        inflight ??= drainOnce()
            .catch((error) => {
                console.warn("Auth lifecycle outbox poll deferred:", error?.code || error?.name || "ERROR");
            })
            .finally(() => {
                inflight = null;
            });
        return inflight;
    }

    return {
        drainOnce,
        start() {
            if (timer) return;
            void tick();
            timer = setInterval(() => { void tick(); }, pollIntervalMs);
            if (typeof timer.unref === "function") timer.unref();
        },
        async stop() {
            if (timer) {
                clearInterval(timer);
                timer = null;
            }
            if (inflight) {
                await inflight;
            }
        }
    };
}
