// Payment Request & Attempt state machines with monotonic webhook event ordering.

export const REQUEST_TRANSITIONS = {
    pending: new Set(["processing", "confirmed", "failed", "expired", "cancelled"]),
    processing: new Set(["confirmed", "failed", "expired"]),
    failed: new Set(["processing", "confirmed", "cancelled", "expired"]),
    confirmed: new Set(["refunded"]),
    expired: new Set([]),
    cancelled: new Set([]),
    refunded: new Set([])
};

export const ATTEMPT_STATUS_RANK = {
    created: 10,
    pending: 20,
    authorized: 30,
    captured: 50,
    failed: 40,
    expired: 40,
    cancelled: 40
};

export function canTransitionRequest(fromStatus, toStatus) {
    if (fromStatus === toStatus) return true;
    return REQUEST_TRANSITIONS[fromStatus]?.has(toStatus) ?? false;
}

/**
 * Determine whether an incoming attempt state transition is strictly forward or
 * safely ignored as stale/out-of-order. Captured payments can NEVER be downgraded
 * to failed/expired/pending/authorized.
 */
export function evaluateAttemptEventOrdering(currentStatus, nextStatus) {
    if (currentStatus === nextStatus) return "duplicate";
    if (currentStatus === "captured") return "stale";
    if ((currentStatus === "failed" || currentStatus === "expired" || currentStatus === "cancelled")
        && nextStatus !== "captured") {
        return "stale";
    }
    const curRank = ATTEMPT_STATUS_RANK[currentStatus] ?? 0;
    const nextRank = ATTEMPT_STATUS_RANK[nextStatus] ?? 0;
    if (nextRank < curRank) return "stale";
    return "apply";
}

export function isRequestCancellable(status) {
    return status === "pending" || status === "failed";
}
