import crypto from "node:crypto";
import { getPool, withGroupTransaction, withServiceTransaction } from "../config/db.js";
import { createPaymentRepository } from "../repositories/payment.repository.js";
import { createProviders } from "../providers/providerFactory.js";
import {
    canTransitionRequest,
    evaluateAttemptEventOrdering,
    isRequestCancellable
} from "./paymentStateMachine.js";
import {
    AppError,
    isValidUuid,
    normalizeCurrency,
    normalizeUuid,
    parsePagination,
    parsePositiveMinor,
    sanitizeText
} from "../utils/errors.js";

function serializeRequest(r) {
    return {
        id: r.id,
        groupId: r.group_id,
        payerUserId: r.payer_user_id,
        recipientUserId: r.recipient_user_id,
        createdBy: r.created_by,
        expenseSettlementId: r.expense_settlement_id,
        amountMinor: String(r.amount_minor),
        currency: String(r.currency).trim(),
        description: r.description,
        notes: r.notes,
        provider: r.provider,
        sandboxMode: Boolean(r.sandbox_mode),
        status: r.status,
        expiresAt: r.expires_at,
        cancelReason: r.cancel_reason,
        version: Number(r.version),
        createdAt: r.created_at,
        updatedAt: r.updated_at
    };
}

function serializeAttempt(a) {
    return {
        id: a.id,
        paymentRequestId: a.payment_request_id,
        groupId: a.group_id,
        payerUserId: a.payer_user_id,
        provider: a.provider,
        providerOrderId: a.provider_order_id,
        amountMinor: String(a.amount_minor),
        currency: String(a.currency).trim(),
        checkoutMode: a.checkout_mode,
        sandboxMode: true,
        status: a.status,
        failureCode: a.failure_code,
        failureReason: a.failure_reason,
        createdAt: a.created_at,
        updatedAt: a.updated_at
    };
}

function serializeTransaction(t) {
    return {
        id: t.id,
        paymentRequestId: t.payment_request_id,
        paymentAttemptId: t.payment_attempt_id,
        groupId: t.group_id,
        payerUserId: t.payer_user_id,
        recipientUserId: t.recipient_user_id,
        expenseSettlementId: t.expense_settlement_id,
        provider: t.provider,
        providerOrderId: t.provider_order_id,
        providerTransactionId: t.provider_transaction_id,
        amountMinor: String(t.amount_minor),
        currency: String(t.currency).trim(),
        sandboxMode: Boolean(t.sandbox_mode),
        status: t.status,
        settlementSyncStatus: t.settlement_sync_status,
        settlementConfirmedAt: t.settlement_confirmed_at,
        reconciledAt: t.reconciled_at,
        createdAt: t.created_at
    };
}

function serializeRefund(r) {
    return {
        id: r.id,
        paymentTransactionId: r.payment_transaction_id,
        paymentRequestId: r.payment_request_id,
        groupId: r.group_id,
        requestedBy: r.requested_by,
        provider: r.provider,
        providerRefundId: r.provider_refund_id,
        amountMinor: String(r.amount_minor),
        currency: String(r.currency).trim(),
        reason: r.reason,
        status: r.status,
        processedAt: r.processed_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at
    };
}

const DEFAULT_EXPIRY_MINUTES = 60;
const PAYMENT_FEATURE_FLAG = "PAYMENTS";

function parseAllowedGroupIds(raw) {
    if (raw instanceof Set) return new Set([...raw].map((s) => String(s).trim().toLowerCase()).filter(Boolean));
    if (Array.isArray(raw)) return new Set(raw.map((s) => String(s).trim().toLowerCase()).filter(Boolean));
    if (typeof raw !== "string" || !raw.trim()) return new Set();
    return new Set(raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export function createPaymentService(deps = {}) {
    const repo = deps.repo ?? createPaymentRepository();
    const resolvePool = () => deps.pool ?? getPool();
    const providers = deps.providers ?? createProviders(deps.env ?? process.env);
    const defaultCurrency = normalizeCurrency(deps.defaultCurrency ?? process.env.DEFAULT_CURRENCY ?? "INR");
    const nodeEnv = (deps.env?.NODE_ENV ?? process.env.NODE_ENV ?? "").toLowerCase();
    const allowSandboxSimulation = deps.allowSandboxSimulation
        ?? (nodeEnv !== "production"
            || (deps.env?.PAYMENT_ALLOW_SANDBOX_SIMULATION ?? process.env.PAYMENT_ALLOW_SANDBOX_SIMULATION ?? "").toLowerCase() === "true");
    const sandboxAllowedGroupIds = parseAllowedGroupIds(
        deps.sandboxAllowedGroupIds ?? deps.env?.PAYMENT_SANDBOX_ALLOWED_GROUP_IDS ?? process.env.PAYMENT_SANDBOX_ALLOWED_GROUP_IDS ?? ""
    );

    const groupClient = deps.groupClient ?? null;
    const expenseClient = deps.expenseClient ?? null;

    function isSandboxGroupAllowed(groupId) {
        const norm = String(groupId || "").trim().toLowerCase();
        if (sandboxAllowedGroupIds.size > 0) return sandboxAllowedGroupIds.has(norm);
        // Fail closed in production when no allowlist is configured.
        return nodeEnv !== "production";
    }

    function assertSandboxGroupAllowed(groupId) {
        if (!isSandboxGroupAllowed(groupId)) {
            throw new AppError(403, "SANDBOX_GROUP_NOT_ALLOWED", "Sandbox payments are restricted to approved test groups");
        }
    }

    async function assertMemberAndFeature({ groupId, userId, token, requestId }) {
        if (!groupClient) {
            throw new AppError(503, "GROUP_UNAVAILABLE", "Group authorization client not configured");
        }
        const member = await groupClient.checkMembership({ groupId, userId, token, requestId });
        if (!member?.is_member) {
            throw new AppError(403, "FORBIDDEN_GROUP_ACCESS", "User is not an active member of this group");
        }
        const feat = await groupClient.checkFeatureEnabled({ groupId, userId, feature: PAYMENT_FEATURE_FLAG, token, requestId });
        if (!feat?.enabled) {
            throw new AppError(403, "FEATURE_DISABLED", "Payments feature is disabled for this group");
        }
        return member;
    }

    async function assertAllMembers({ actorId, groupId, userIds, token, requestId }) {
        if (!groupClient) {
            throw new AppError(503, "GROUP_UNAVAILABLE", "Group authorization client not configured");
        }
        const res = await groupClient.checkGroupMemberships({ groupId, userId: actorId, memberIds: userIds, token, requestId });
        const byId = new Map((res?.memberships || []).map((m) => [String(m.user_id).toLowerCase(), Boolean(m.is_member)]));
        for (const uid of userIds) {
            if (!byId.get(uid)) {
                throw new AppError(400, "INVALID_PARTICIPANT", `User ${uid} is not an active member of this group`);
            }
        }
    }

    async function lookupEntityGroupId(fn, id, notFoundCode) {
        const groupId = await withServiceTransaction(resolvePool(), (client) => fn(client, id));
        if (!groupId) throw new AppError(404, notFoundCode, "Payment record not found");
        return groupId;
    }

    async function syncExpenseSettlement(txRow) {
        if (!txRow.expense_settlement_id || !expenseClient?.confirmVerifiedPaymentSettlement) {
            return txRow;
        }
        try {
            await expenseClient.confirmVerifiedPaymentSettlement({
                paymentTransactionId: txRow.id,
                groupId: txRow.group_id,
                expenseSettlementId: txRow.expense_settlement_id,
                payerUserId: txRow.payer_user_id,
                recipientUserId: txRow.recipient_user_id,
                amountMinor: String(txRow.amount_minor),
                currency: String(txRow.currency).trim(),
                provider: txRow.provider,
                providerTransactionId: txRow.provider_transaction_id,
                sandboxMode: Boolean(txRow.sandbox_mode),
                verificationSource: txRow.sandbox_mode ? txRow.provider : "verified_provider"
            });
            return withServiceTransaction(resolvePool(), async (client) => {
                const updated = await repo.updateTransactionSettlementSync(client, {
                    id: txRow.id,
                    syncStatus: "synced",
                    confirmedAt: new Date().toISOString()
                });
                await client.query(
                    `UPDATE payment_service.payment_reconciliation_jobs
                     SET status = 'completed', completed_at = COALESCE(completed_at, now()), last_error = NULL
                     WHERE job_type = 'confirm_settlement' AND payment_transaction_id = $1 AND status = 'pending'`,
                    [txRow.id]
                );
                await repo.insertOutboxEvent(client, {
                    groupId: txRow.group_id,
                    eventType: "payment.settlement_synced",
                    payload: { paymentTransactionId: txRow.id, expenseSettlementId: txRow.expense_settlement_id }
                });
                return updated;
            });
        } catch (err) {
            return withServiceTransaction(resolvePool(), async (client) => {
                // Keep transaction confirmed and reconciliation job pending for durable retry!
                const updated = await repo.updateTransactionSettlementSync(client, {
                    id: txRow.id,
                    syncStatus: "failed"
                });
                await client.query(
                    `UPDATE payment_service.payment_reconciliation_jobs
                     SET last_error = $2, next_attempt_at = now() + interval '5 seconds'
                     WHERE job_type = 'confirm_settlement' AND payment_transaction_id = $1 AND status = 'pending'`,
                    [txRow.id, String(err?.code || "EXPENSE_SYNC_FAILED").slice(0, 64)]
                );
                await repo.insertOutboxEvent(client, {
                    groupId: txRow.group_id,
                    eventType: "payment.settlement_sync_failed",
                    payload: { paymentTransactionId: txRow.id, expenseSettlementId: txRow.expense_settlement_id }
                });
                return updated;
            });
        }
    }

    return {
        async authorizeEvents({ groupId: rawGroupId, userId, token, requestId }) {
            const groupId = normalizeUuid(rawGroupId, "groupId");
            await assertMemberAndFeature({ groupId, userId, token, requestId });
        },

        async getCard({ actorId, token, requestId, groupId: rawGroupId, entityId: rawId }) {
            const groupId = normalizeUuid(rawGroupId, "groupId");
            const entityId = normalizeUuid(rawId, "entityId");
            await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const reqRow = await repo.getRequestById(client, entityId);
                if (!reqRow || reqRow.group_id !== groupId) {
                    throw new AppError(404, "PAYMENT_NOT_FOUND", "Payment record not found in this group");
                }
                return {
                    id: reqRow.id,
                    groupId: reqRow.group_id,
                    title: reqRow.description,
                    amountMinor: String(reqRow.amount_minor),
                    currency: String(reqRow.currency).trim(),
                    status: reqRow.status,
                    sandboxMode: Boolean(reqRow.sandbox_mode),
                    provider: reqRow.provider
                };
            });
        },

        async createPaymentRequest({ actorId, token, requestId, groupId: rawGroupId, body = {} }) {
            const groupId = normalizeUuid(rawGroupId, "groupId");
            await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            assertSandboxGroupAllowed(groupId);

            const payerUserId = normalizeUuid(body.payerUserId ?? body.payer_user_id, "payerUserId");
            const recipientUserId = normalizeUuid(body.recipientUserId ?? body.recipient_user_id, "recipientUserId");
            if (payerUserId === recipientUserId) {
                throw new AppError(400, "INVALID_PARTIES", "Payer and recipient must be different users");
            }
            if (actorId !== payerUserId && actorId !== recipientUserId) {
                throw new AppError(403, "FORBIDDEN", "Only the payer or recipient may create this payment request");
            }
            const amountMinor = parsePositiveMinor(body.amountMinor ?? body.amount_minor, "amountMinor");
            const currency = normalizeCurrency(body.currency, defaultCurrency);
            const description = sanitizeText(body.description, { maxLen: 200, required: true, fieldName: "description" });
            const notes = sanitizeText(body.notes, { maxLen: 500, fieldName: "notes" });
            const idempotencyKey = normalizeUuid(body.idempotencyKey ?? body.idempotency_key, "idempotencyKey");
            const rawSettlementId = body.expenseSettlementId ?? body.expense_settlement_id ?? null;
            const expenseSettlementId = rawSettlementId ? normalizeUuid(rawSettlementId, "expenseSettlementId") : null;
            const expiryMinutes = Number(body.expiresInMinutes ?? DEFAULT_EXPIRY_MINUTES);
            if (!Number.isInteger(expiryMinutes) || expiryMinutes < 5 || expiryMinutes > 10_080) {
                throw new AppError(400, "INVALID_EXPIRY", "expiresInMinutes must be between 5 and 10080");
            }

            await assertAllMembers({ actorId, groupId, userIds: [payerUserId, recipientUserId], token, requestId });

            // Optional authoritative Expense outstanding-balance validation when linked or client supplied
            if (expenseClient?.getOutstandingBalance && body.validateOutstanding !== false) {
                const outstanding = await expenseClient.getOutstandingBalance({
                    groupId,
                    fromUserId: payerUserId,
                    toUserId: recipientUserId,
                    currency,
                    token,
                    requestId
                });
                if (outstanding !== null && outstanding !== undefined) {
                    const maxAllowed = BigInt(outstanding);
                    if (maxAllowed <= 0n) {
                        throw new AppError(409, "NO_OUTSTANDING_BALANCE", "No outstanding expense balance exists between these members");
                    }
                    if (amountMinor > maxAllowed) {
                        throw new AppError(
                            409,
                            "EXCEEDS_OUTSTANDING_BALANCE",
                            `Requested amount exceeds remaining balance (${maxAllowed.toString()} minor units)`
                        );
                    }
                }
            }

            const activeProvider = providers.getActive();
            const expiresAt = new Date(Date.now() + expiryMinutes * 60_000).toISOString();

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                await repo.lockGroup(client, groupId);
                const existing = await repo.findRequestByIdempotency(client, { groupId, createdBy: actorId, idempotencyKey });
                if (existing) {
                    return { created: false, request: serializeRequest(existing) };
                }
                const row = await repo.insertRequest(client, {
                    groupId,
                    payerUserId,
                    recipientUserId,
                    createdBy: actorId,
                    expenseSettlementId,
                    amountMinor: amountMinor.toString(),
                    currency,
                    description,
                    notes,
                    provider: activeProvider.name,
                    idempotencyKey,
                    expiresAt
                });
                const serialized = serializeRequest(row);
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "request",
                    entityId: row.id,
                    action: "request_created",
                    actorId,
                    afterState: serialized
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "payment.request_created",
                    payload: { paymentRequestId: row.id, groupId, payerUserId, recipientUserId, amountMinor: amountMinor.toString(), currency, sandboxMode: true }
                });
                return { created: true, request: serialized };
            });
        },

        async listGroupRequests({ actorId, token, requestId, groupId: rawGroupId, query = {} }) {
            const groupId = normalizeUuid(rawGroupId, "groupId");
            await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            const { limit, offset } = parsePagination(query);
            const direction = String(query.direction || "all").trim().toLowerCase();
            if (!["all", "incoming", "outgoing"].includes(direction)) {
                throw new AppError(400, "INVALID_DIRECTION", "direction must be all, incoming, or outgoing");
            }
            const status = query.status ? String(query.status).trim().toLowerCase() : null;
            if (status && !["pending", "processing", "confirmed", "failed", "expired", "cancelled", "refunded"].includes(status)) {
                throw new AppError(400, "INVALID_STATUS", "Invalid payment request status filter");
            }
            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const { rows, total } = await repo.listRequests(client, { groupId, userId: actorId, direction, status, limit, offset });
                return { items: rows.map(serializeRequest), total, limit, offset };
            });
        },

        async getRequestDetails({ actorId, token, requestId, paymentRequestId: rawId }) {
            const paymentRequestId = normalizeUuid(rawId, "paymentRequestId");
            const groupId = await lookupEntityGroupId(repo.findRequestGroupId, paymentRequestId, "PAYMENT_REQUEST_NOT_FOUND");
            await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const reqRow = await repo.getRequestById(client, paymentRequestId);
                if (!reqRow) throw new AppError(404, "PAYMENT_REQUEST_NOT_FOUND", "Payment request not found");
                const txRow = await repo.findConfirmedTransactionForRequest(client, paymentRequestId);
                return {
                    request: serializeRequest(reqRow),
                    transaction: txRow ? serializeTransaction(txRow) : null
                };
            });
        },

        async cancelRequest({ actorId, token, requestId, paymentRequestId: rawId, reason = null }) {
            const paymentRequestId = normalizeUuid(rawId, "paymentRequestId");
            const groupId = await lookupEntityGroupId(repo.findRequestGroupId, paymentRequestId, "PAYMENT_REQUEST_NOT_FOUND");
            const member = await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            const cleanReason = sanitizeText(reason, { maxLen: 300, fieldName: "reason" });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const locked = await repo.getRequestById(client, paymentRequestId, { forUpdate: true });
                if (!locked) throw new AppError(404, "PAYMENT_REQUEST_NOT_FOUND", "Payment request not found");
                if (locked.created_by !== actorId && locked.payer_user_id !== actorId && locked.recipient_user_id !== actorId && member.role !== "OWNER") {
                    throw new AppError(403, "FORBIDDEN", "Not authorized to cancel this payment request");
                }
                if (locked.status === "cancelled") return serializeRequest(locked);
                if (!isRequestCancellable(locked.status)) {
                    throw new AppError(409, "REQUEST_NOT_CANCELLABLE", `Cannot cancel payment request in status ${locked.status}`);
                }
                const beforeState = serializeRequest(locked);
                const updated = await repo.updateRequestStatus(client, {
                    requestId: paymentRequestId,
                    status: "cancelled",
                    cancelledBy: actorId,
                    cancelReason: cleanReason
                });
                const afterState = serializeRequest(updated);
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "request",
                    entityId: paymentRequestId,
                    action: "request_cancelled",
                    actorId,
                    beforeState,
                    afterState
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "payment.request_cancelled",
                    payload: { paymentRequestId, groupId, cancelledBy: actorId, reason: cleanReason }
                });
                return afterState;
            });
        },

        async createAttempt({ actorId, token, requestId, paymentRequestId: rawId, body = {} }) {
            const paymentRequestId = normalizeUuid(rawId, "paymentRequestId");
            const clientAttemptId = normalizeUuid(body.clientAttemptId ?? body.client_attempt_id, "clientAttemptId");
            const groupId = await lookupEntityGroupId(repo.findRequestGroupId, paymentRequestId, "PAYMENT_REQUEST_NOT_FOUND");
            await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            assertSandboxGroupAllowed(groupId);

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                await repo.lockGroup(client, groupId);
                const reqRow = await repo.getRequestById(client, paymentRequestId, { forUpdate: true });
                if (!reqRow) throw new AppError(404, "PAYMENT_REQUEST_NOT_FOUND", "Payment request not found");
                if (reqRow.payer_user_id !== actorId) {
                    throw new AppError(403, "FORBIDDEN", "Only the designated payer may initiate payment");
                }
                if (new Date(reqRow.expires_at).getTime() <= Date.now() && reqRow.status === "pending") {
                    await repo.updateRequestStatus(client, { requestId: paymentRequestId, status: "expired" });
                    await repo.insertOutboxEvent(client, {
                        groupId,
                        eventType: "payment.request_expired",
                        payload: { paymentRequestId, groupId }
                    });
                    throw new AppError(409, "REQUEST_EXPIRED", "Payment request has expired");
                }
                if (!["pending", "failed", "processing"].includes(reqRow.status)) {
                    throw new AppError(409, "INVALID_REQUEST_STATE", `Cannot pay request in status ${reqRow.status}`);
                }

                const existing = await repo.findAttemptByIdempotency(client, { paymentRequestId, clientAttemptId });
                if (existing) {
                    return { created: false, attempt: serializeAttempt(existing), checkoutLabel: "SANDBOX / TEST PAYMENT ONLY" };
                }

                const provider = providers.getByName(reqRow.provider);
                if (!provider) throw new AppError(500, "PROVIDER_UNAVAILABLE", "Configured payment provider unavailable");

                const attemptId = crypto.randomUUID();
                const order = await provider.createOrder({
                    paymentRequestId,
                    attemptId,
                    amountMinor: String(reqRow.amount_minor),
                    currency: String(reqRow.currency).trim()
                });

                const attempt = await repo.insertAttempt(client, {
                    id: attemptId,
                    paymentRequestId,
                    groupId,
                    payerUserId: actorId,
                    provider: provider.name,
                    providerOrderId: order.providerOrderId,
                    clientAttemptId,
                    amountMinor: String(reqRow.amount_minor),
                    currency: String(reqRow.currency).trim(),
                    checkoutMode: order.checkoutMode
                });

                if (reqRow.status === "pending" || reqRow.status === "failed") {
                    await repo.updateRequestStatus(client, { requestId: paymentRequestId, status: "processing" });
                }

                const serialized = serializeAttempt(attempt);
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "attempt",
                    entityId: attempt.id,
                    action: "attempt_created",
                    actorId,
                    afterState: serialized
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "payment.attempt_created",
                    payload: { paymentRequestId, attemptId: attempt.id, groupId, provider: provider.name, sandboxMode: true }
                });
                return { created: true, attempt: serialized, checkoutLabel: order.sandboxLabel };
            });
        },

        /**
         * Raw-body HMAC webhook verifier & state reconciler.
         * Never trusts unverified client callbacks or replayed payloads.
         */
        async handleWebhook({ providerName, rawBody, headers = {} }) {
            const provider = providers.getByName(providerName);
            if (!provider) {
                throw new AppError(404, "UNKNOWN_PROVIDER", "Unsupported payment webhook provider");
            }
            if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) {
                throw new AppError(400, "RAW_BODY_REQUIRED", "Raw request body is required for signature verification");
            }
            if (!provider.verifyWebhookSignature({ rawBody, headers })) {
                throw new AppError(401, "INVALID_SIGNATURE", "Webhook signature verification failed");
            }

            const event = provider.parseWebhookEvent({ rawBody, headers });
            const payloadSha256 = crypto.createHash("sha256").update(rawBody).digest("hex");

            let txToSync = null;

            const result = await withServiceTransaction(resolvePool(), async (client) => {
                const inserted = await repo.insertWebhookEventIfNew(client, {
                    provider: provider.name,
                    providerEventId: event.eventId,
                    eventType: event.eventType,
                    providerOrderId: event.providerOrderId,
                    providerTransactionId: event.providerTransactionId,
                    payloadSha256,
                    eventOccurredAt: event.occurredAt.toISOString()
                });

                if (!inserted) {
                    const prev = await repo.getWebhookEventByProviderId(client, {
                        provider: provider.name,
                        providerEventId: event.eventId
                    });
                    if (prev && prev.payload_sha256 !== payloadSha256) {
                        throw new AppError(409, "WEBHOOK_PAYLOAD_MISMATCH", "Replayed event ID carried modified payload");
                    }
                    return { status: "ignored_duplicate", duplicate: true, eventId: event.eventId };
                }

                // Refund events locate transaction by provider_transaction_id or provider_refund_id
                if (event.eventType.startsWith("refund.")) {
                    const rfnd = event.providerRefundId
                        ? await repo.findRefundByProviderRefundId(client, event.providerRefundId, { forUpdate: true })
                        : null;
                    if (!rfnd) {
                        await repo.updateWebhookEventStatus(client, { id: inserted.id, processingStatus: "rejected", failureReason: "REFUND_NOT_FOUND" });
                        return { status: "rejected", reason: "REFUND_NOT_FOUND" };
                    }
                    await repo.lockGroup(client, rfnd.group_id);
                    const txRow = await repo.getTransactionById(client, rfnd.payment_transaction_id, { forUpdate: true });
                    if (rfnd.status === "processed" || (rfnd.status === "failed" && event.eventType === "refund.pending")) {
                        await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: rfnd.group_id, processingStatus: "ignored_stale" });
                        return { status: "ignored_stale", eventId: event.eventId };
                    }
                    const nextRefundStatus = event.eventType === "refund.processed"
                        ? "processed"
                        : event.eventType === "refund.failed"
                        ? "failed"
                        : "pending";
                    await repo.updateRefundStatus(client, { id: rfnd.id, status: nextRefundStatus });

                    if (nextRefundStatus === "processed") {
                        const processedSum = await repo.sumProcessedRefundsForTx(client, txRow.id);
                        if (processedSum >= BigInt(txRow.amount_minor)) {
                            await repo.updateTransactionStatus(client, { id: txRow.id, status: "refunded" });
                            await repo.updateRequestStatus(client, { requestId: txRow.payment_request_id, status: "refunded" });
                        }
                        await repo.insertOutboxEvent(client, {
                            groupId: rfnd.group_id,
                            eventType: "payment.refunded",
                            payload: { refundId: rfnd.id, paymentTransactionId: txRow.id, amountMinor: String(rfnd.amount_minor), currency: String(rfnd.currency).trim() }
                        });
                    } else if (nextRefundStatus === "failed") {
                        await repo.insertOutboxEvent(client, {
                            groupId: rfnd.group_id,
                            eventType: "payment.refund_failed",
                            payload: { refundId: rfnd.id, paymentTransactionId: txRow.id }
                        });
                    }
                    await repo.insertAuditLog(client, {
                        groupId: rfnd.group_id,
                        entityType: "refund",
                        entityId: rfnd.id,
                        action: `webhook_${nextRefundStatus}`,
                        afterState: { refundId: rfnd.id, status: nextRefundStatus, eventId: event.eventId }
                    });
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: rfnd.group_id, processingStatus: "processed" });
                    return { status: "processed", eventId: event.eventId, refundStatus: nextRefundStatus };
                }

                // Order / payment lifecycle events
                if (!event.providerOrderId) {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, processingStatus: "rejected", failureReason: "MISSING_ORDER_ID" });
                    return { status: "rejected", reason: "MISSING_ORDER_ID" };
                }
                const attempt = await repo.findAttemptByProviderOrderId(client, {
                    provider: provider.name,
                    providerOrderId: event.providerOrderId,
                    forUpdate: true
                });
                if (!attempt) {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, processingStatus: "rejected", failureReason: "ORDER_NOT_FOUND" });
                    return { status: "rejected", reason: "ORDER_NOT_FOUND" };
                }

                await repo.lockGroup(client, attempt.group_id);
                const reqRow = await repo.getRequestById(client, attempt.payment_request_id, { forUpdate: true });

                if (reqRow?.sandbox_mode && !isSandboxGroupAllowed(attempt.group_id)) {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "rejected", failureReason: "SANDBOX_GROUP_NOT_ALLOWED" });
                    return { status: "rejected", reason: "SANDBOX_GROUP_NOT_ALLOWED" };
                }

                // Reconcile monetary amount, currency, and payer identity strictly against server DB state
                if (event.amountMinor !== null && BigInt(event.amountMinor) !== BigInt(attempt.amount_minor)) {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "rejected", failureReason: "AMOUNT_MISMATCH" });
                    await repo.insertAuditLog(client, { groupId: attempt.group_id, entityType: "webhook", entityId: inserted.id, action: "reconciliation_amount_mismatch", afterState: { eventId: event.eventId } });
                    return { status: "rejected", reason: "AMOUNT_MISMATCH" };
                }
                if (event.currency && event.currency !== String(attempt.currency).trim()) {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "rejected", failureReason: "CURRENCY_MISMATCH" });
                    return { status: "rejected", reason: "CURRENCY_MISMATCH" };
                }
                if (event.payerUserId && isValidUuid(event.payerUserId) && event.payerUserId !== attempt.payer_user_id) {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "rejected", failureReason: "PAYER_MISMATCH" });
                    return { status: "rejected", reason: "PAYER_MISMATCH" };
                }

                const targetAttemptStatus = event.eventType === "payment.captured"
                    ? "captured"
                    : event.eventType === "payment.authorized"
                    ? "authorized"
                    : event.eventType === "payment.failed"
                    ? "failed"
                    : event.eventType === "order.expired"
                    ? "expired"
                    : null;

                if (!targetAttemptStatus) {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "ignored_stale", failureReason: "UNHANDLED_EVENT_TYPE" });
                    return { status: "ignored_stale", eventId: event.eventId };
                }

                const orderDecision = evaluateAttemptEventOrdering(attempt.status, targetAttemptStatus);
                if (orderDecision === "duplicate") {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "ignored_duplicate" });
                    return { status: "ignored_duplicate", duplicate: true, eventId: event.eventId };
                }
                if (orderDecision === "stale") {
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "ignored_stale" });
                    return { status: "ignored_stale", stale: true, eventId: event.eventId };
                }

                if (targetAttemptStatus === "captured") {
                    if (!event.providerTransactionId) {
                        await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "rejected", failureReason: "MISSING_TRANSACTION_ID" });
                        return { status: "rejected", reason: "MISSING_TRANSACTION_ID" };
                    }
                    const existingConfirmed = await repo.findConfirmedTransactionForRequest(client, reqRow.id);
                    if (existingConfirmed) {
                        await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "ignored_duplicate", failureReason: "ALREADY_CONFIRMED" });
                        return { status: "ignored_duplicate", duplicate: true, eventId: event.eventId };
                    }
                    await repo.updateAttemptStatus(client, { attemptId: attempt.id, status: "captured" });
                    if (canTransitionRequest(reqRow.status, "confirmed")) {
                        await repo.updateRequestStatus(client, { requestId: reqRow.id, status: "confirmed" });
                    }
                    const syncStatus = reqRow.expense_settlement_id ? "pending" : "not_applicable";
                    const txRow = await repo.insertTransaction(client, {
                        paymentRequestId: reqRow.id,
                        paymentAttemptId: attempt.id,
                        groupId: reqRow.group_id,
                        payerUserId: reqRow.payer_user_id,
                        recipientUserId: reqRow.recipient_user_id,
                        expenseSettlementId: reqRow.expense_settlement_id,
                        provider: provider.name,
                        providerOrderId: attempt.provider_order_id,
                        providerTransactionId: event.providerTransactionId,
                        amountMinor: String(attempt.amount_minor),
                        currency: String(attempt.currency).trim(),
                        webhookEventId: inserted.id,
                        settlementSyncStatus: syncStatus
                    });
                    txToSync = txRow;
                    await repo.insertAuditLog(client, {
                        groupId: reqRow.group_id,
                        entityType: "transaction",
                        entityId: txRow.id,
                        action: "payment_confirmed",
                        afterState: serializeTransaction(txRow)
                    });
                    await repo.insertOutboxEvent(client, {
                        groupId: reqRow.group_id,
                        eventType: "payment.confirmed",
                        payload: {
                            paymentTransactionId: txRow.id,
                            paymentRequestId: reqRow.id,
                            groupId: reqRow.group_id,
                            amountMinor: String(txRow.amount_minor),
                            currency: String(txRow.currency).trim(),
                            sandboxMode: true
                        }
                    });
                    if (txRow.expense_settlement_id && deps.enableReconciliationQueue !== false) {
                        await repo.enqueueReconciliationJob(client, {
                            groupId: reqRow.group_id,
                            jobType: "confirm_settlement",
                            paymentTransactionId: txRow.id,
                            expenseSettlementId: txRow.expense_settlement_id,
                            payload: {
                                payerUserId: txRow.payer_user_id,
                                recipientUserId: txRow.recipient_user_id,
                                amountMinor: String(txRow.amount_minor),
                                currency: String(txRow.currency).trim(),
                                provider: txRow.provider,
                                providerTransactionId: txRow.provider_transaction_id,
                                expenseSettlementId: txRow.expense_settlement_id,
                                sandboxMode: Boolean(txRow.sandbox_mode),
                                verificationSource: txRow.sandbox_mode ? txRow.provider : "verified_provider"
                            }
                        });
                    }
                    await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "processed" });
                    return { status: "processed", eventId: event.eventId, transaction: serializeTransaction(txRow) };
                }

                // authorized / failed / expired
                await repo.updateAttemptStatus(client, {
                    attemptId: attempt.id,
                    status: targetAttemptStatus,
                    failureCode: event.failureCode,
                    failureReason: event.failureReason
                });
                if ((targetAttemptStatus === "failed" || targetAttemptStatus === "expired")
                    && canTransitionRequest(reqRow.status, targetAttemptStatus)) {
                    await repo.updateRequestStatus(client, { requestId: reqRow.id, status: targetAttemptStatus });
                    await repo.insertOutboxEvent(client, {
                        groupId: reqRow.group_id,
                        eventType: targetAttemptStatus === "failed" ? "payment.failed" : "payment.request_expired",
                        payload: { paymentRequestId: reqRow.id, attemptId: attempt.id, groupId: reqRow.group_id }
                    });
                }
                await repo.insertAuditLog(client, {
                    groupId: reqRow.group_id,
                    entityType: "attempt",
                    entityId: attempt.id,
                    action: `webhook_${targetAttemptStatus}`,
                    afterState: { attemptId: attempt.id, status: targetAttemptStatus, eventId: event.eventId }
                });
                await repo.updateWebhookEventStatus(client, { id: inserted.id, groupId: attempt.group_id, processingStatus: "processed" });
                return { status: "processed", eventId: event.eventId, attemptStatus: targetAttemptStatus };
            });

            if (txToSync && txToSync.expense_settlement_id) {
                const synced = await syncExpenseSettlement(txToSync);
                if (synced && result.transaction) result.transaction = serializeTransaction(synced);
            }
            return result;
        },

        /**
         * Explicit sandbox-only simulation helper: NEVER updates DB directly.
         * Signs a synthetic webhook with the server mock secret and runs it through handleWebhook().
         */
        async simulateSandboxAttempt({ actorId, token, requestId, attemptId: rawId, outcome = "captured" }) {
            if (!allowSandboxSimulation || providers.activeName !== "mock_sandbox") {
                throw new AppError(403, "SANDBOX_SIMULATION_DISABLED", "Sandbox simulation is only permitted in mock_sandbox mode");
            }
            if (!["captured", "failed"].includes(outcome)) {
                throw new AppError(400, "INVALID_OUTCOME", "outcome must be captured or failed");
            }
            const attemptId = normalizeUuid(rawId, "attemptId");
            const groupId = await lookupEntityGroupId(repo.findAttemptGroupId, attemptId, "ATTEMPT_NOT_FOUND");
            await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            assertSandboxGroupAllowed(groupId);

            const attempt = await withGroupTransaction(resolvePool(), { groupId, userId: actorId }, (client) => repo.getAttemptById(client, attemptId));
            if (!attempt) throw new AppError(404, "ATTEMPT_NOT_FOUND", "Payment attempt not found");
            if (attempt.payer_user_id !== actorId) {
                throw new AppError(403, "FORBIDDEN", "Only the payer may simulate their sandbox attempt");
            }
            const provider = providers.getByName("mock_sandbox");
            const eventId = `mock_evt_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
            const payId = `mock_pay_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
            const signed = provider.signWebhookPayload({
                event_id: eventId,
                event_type: outcome === "captured" ? "payment.captured" : "payment.failed",
                occurred_at: new Date().toISOString(),
                data: {
                    provider_order_id: attempt.provider_order_id,
                    provider_transaction_id: outcome === "captured" ? payId : null,
                    amount_minor: String(attempt.amount_minor),
                    currency: String(attempt.currency).trim(),
                    payer_user_id: attempt.payer_user_id,
                    failure_code: outcome === "failed" ? "SANDBOX_DECLINED" : null,
                    failure_reason: outcome === "failed" ? "Simulated sandbox decline" : null
                }
            });
            return this.handleWebhook({
                providerName: "mock_sandbox",
                rawBody: signed.rawBody,
                headers: {
                    [signed.signatureHeader]: signed.signature,
                    "x-circleup-event-id": eventId
                }
            });
        },

        async listGroupTransactions({ actorId, token, requestId, groupId: rawGroupId, query = {} }) {
            const groupId = normalizeUuid(rawGroupId, "groupId");
            await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            const { limit, offset } = parsePagination(query);
            const status = query.status ? String(query.status).trim().toLowerCase() : null;
            if (status && !["confirmed", "refund_pending", "refunded", "failed"].includes(status)) {
                throw new AppError(400, "INVALID_STATUS", "Invalid transaction status filter");
            }
            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const { rows, total } = await repo.listTransactions(client, { groupId, status, limit, offset });
                return { items: rows.map(serializeTransaction), total, limit, offset };
            });
        },

        async requestRefund({ actorId, token, requestId, transactionId: rawTxId, body = {} }) {
            const transactionId = normalizeUuid(rawTxId, "transactionId");
            const groupId = await lookupEntityGroupId(repo.findTransactionGroupId, transactionId, "TRANSACTION_NOT_FOUND");
            const member = await assertMemberAndFeature({ groupId, userId: actorId, token, requestId });
            assertSandboxGroupAllowed(groupId);
            const idempotencyKey = normalizeUuid(body.idempotencyKey ?? body.idempotency_key, "idempotencyKey");
            const reason = sanitizeText(body.reason, { maxLen: 300, fieldName: "reason" });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                await repo.lockGroup(client, groupId);
                const txRow = await repo.getTransactionById(client, transactionId, { forUpdate: true });
                if (!txRow) throw new AppError(404, "TRANSACTION_NOT_FOUND", "Transaction not found");
                if (txRow.recipient_user_id !== actorId && member.role !== "OWNER") {
                    throw new AppError(403, "FORBIDDEN", "Only the recipient or group owner may initiate a refund");
                }
                const existing = await repo.findRefundByIdempotency(client, { paymentTransactionId: transactionId, idempotencyKey });
                if (existing) {
                    return { created: false, refund: serializeRefund(existing) };
                }
                if (txRow.status !== "confirmed" && txRow.status !== "refund_pending") {
                    throw new AppError(409, "REFUND_NOT_ALLOWED", `Cannot refund transaction in status ${txRow.status}`);
                }
                const amountMinor = body.amountMinor !== undefined
                    ? parsePositiveMinor(body.amountMinor, "amountMinor")
                    : BigInt(txRow.amount_minor);
                const alreadyRefunded = await repo.sumActiveRefundsForTx(client, transactionId);
                const remaining = BigInt(txRow.amount_minor) - alreadyRefunded;
                if (amountMinor > remaining) {
                    throw new AppError(409, "REFUND_EXCEEDS_REMAINING", `Refund exceeds remaining refundable amount (${remaining.toString()} minor units)`);
                }
                const provider = providers.getByName(txRow.provider);
                if (!provider || !provider.supportsRefunds) {
                    throw new AppError(409, "REFUNDS_UNSUPPORTED", "Provider does not support refunds");
                }
                const providerRefund = await provider.createRefund({
                    paymentTransactionId: transactionId,
                    providerTransactionId: txRow.provider_transaction_id,
                    amountMinor: amountMinor.toString(),
                    currency: String(txRow.currency).trim(),
                    idempotencyKey,
                    reason
                });
                const refund = await repo.insertRefund(client, {
                    paymentTransactionId: transactionId,
                    paymentRequestId: txRow.payment_request_id,
                    groupId,
                    requestedBy: actorId,
                    provider: provider.name,
                    providerRefundId: providerRefund.providerRefundId,
                    idempotencyKey,
                    amountMinor: amountMinor.toString(),
                    currency: String(txRow.currency).trim(),
                    reason,
                    status: providerRefund.status
                });
                if (providerRefund.status === "processed" && alreadyRefunded + amountMinor >= BigInt(txRow.amount_minor)) {
                    await repo.updateTransactionStatus(client, { id: transactionId, status: "refunded" });
                    await repo.updateRequestStatus(client, { requestId: txRow.payment_request_id, status: "refunded" });
                } else {
                    await repo.updateTransactionStatus(client, { id: transactionId, status: "refund_pending" });
                }
                const serialized = serializeRefund(refund);
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "refund",
                    entityId: refund.id,
                    action: providerRefund.status === "processed" ? "refund_processed" : "refund_requested",
                    actorId,
                    afterState: serialized
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: providerRefund.status === "processed" ? "payment.refunded" : "payment.refund_requested",
                    payload: { refundId: refund.id, paymentTransactionId: transactionId, groupId, amountMinor: amountMinor.toString(), currency: String(txRow.currency).trim() }
                });
                if (providerRefund.status === "processed" && txRow.expense_settlement_id && deps.enableReconciliationQueue !== false) {
                    await repo.enqueueReconciliationJob(client, {
                        groupId,
                        jobType: "refund_compensation",
                        paymentTransactionId: transactionId,
                        refundId: refund.id,
                        expenseSettlementId: txRow.expense_settlement_id,
                        payload: {
                            amountMinor: amountMinor.toString(),
                            currency: String(txRow.currency).trim(),
                            provider: provider.name,
                            providerRefundId: providerRefund.providerRefundId,
                            reason: reason || "",
                            expenseSettlementId: txRow.expense_settlement_id,
                            sandboxMode: Boolean(txRow.sandbox_mode)
                        }
                    });
                }
                return { created: true, refund: serialized };
            });
        },

        // Service-only gRPC handlers
        async getGroupSummaryForGrpc({ groupId, currency }) {
            const gid = normalizeUuid(groupId, "groupId");
            const cur = normalizeCurrency(currency, defaultCurrency);
            return withServiceTransaction(resolvePool(), (client) => repo.getGroupSummaryForGrpc(client, { groupId: gid, currency: cur }));
        },

        async checkUserHasPendingForGrpc({ userId, groupId = null }) {
            const uid = normalizeUuid(userId, "userId");
            const gid = groupId ? normalizeUuid(groupId, "groupId") : null;
            return withServiceTransaction(resolvePool(), (client) => repo.countUserPendingForGrpc(client, uid, gid));
        },

        async handleAccountLifecycleEvent(req) {
            const eventId = normalizeUuid(req.event_id, "event_id");
            const userId = normalizeUuid(req.user_id, "user_id");
            const status = String(req.status || "").toUpperCase();
            if (!["ACTIVE", "SUSPENDED", "DELETED"].includes(status)) {
                throw new AppError(400, "INVALID_LIFECYCLE_STATUS", "Invalid account lifecycle status");
            }
            const ver = BigInt(req.account_version ?? 0);
            if (ver < 1n) throw new AppError(400, "INVALID_ACCOUNT_VERSION", "account_version must be >= 1");
            const occurredAt = req.occurred_at ? new Date(req.occurred_at) : null;
            if (!occurredAt || Number.isNaN(occurredAt.getTime())) {
                throw new AppError(400, "INVALID_OCCURRED_AT", "Invalid occurred_at timestamp");
            }
            return withServiceTransaction(resolvePool(), (client) =>
                repo.recordAccountLifecycleEvent(client, {
                    eventId,
                    userId,
                    status,
                    accountVersion: ver.toString(),
                    occurredAt: occurredAt.toISOString()
                })
            );
        }
    };
}
