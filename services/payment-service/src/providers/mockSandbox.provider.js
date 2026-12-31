import crypto from "node:crypto";
import { AppError } from "../utils/errors.js";

function timingSafeHexMatch(actualHex, expectedHex) {
    if (typeof actualHex !== "string" || typeof expectedHex !== "string") return false;
    const a = actualHex.trim().toLowerCase();
    const b = expectedHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/**
 * Deterministic zero-network sandbox payment adapter for local development & automated tests.
 * Never connects to real banking rails or moves real funds.
 */
export function createMockSandboxProvider({ webhookSecret } = {}) {
    if (!webhookSecret || webhookSecret.length < 16) {
        throw new AppError(500, "SANDBOX_CONFIG_INVALID", "PAYMENT_MOCK_WEBHOOK_SECRET must be at least 16 characters");
    }

    function signRawBody(rawBody) {
        const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
        return crypto.createHmac("sha256", webhookSecret).update(buf).digest("hex");
    }

    return {
        name: "mock_sandbox",
        sandboxMode: true,
        supportsRefunds: true,

        async createOrder({ paymentRequestId, attemptId, amountMinor, currency }) {
            const digest = crypto
                .createHash("sha256")
                .update(`${paymentRequestId}:${attemptId}:${amountMinor}:${currency}`)
                .digest("hex")
                .slice(0, 18);
            return {
                provider: "mock_sandbox",
                checkoutMode: "sandbox",
                providerOrderId: `mock_order_${digest}`,
                amountMinor: String(amountMinor),
                currency,
                sandboxLabel: "SANDBOX TEST ORDER — NO REAL MONEY"
            };
        },

        async createRefund({ paymentTransactionId, providerTransactionId, amountMinor, currency, idempotencyKey }) {
            const digest = crypto
                .createHash("sha256")
                .update(`${paymentTransactionId}:${providerTransactionId}:${amountMinor}:${currency}:${idempotencyKey}`)
                .digest("hex")
                .slice(0, 18);
            return {
                provider: "mock_sandbox",
                providerRefundId: `mock_rfnd_${digest}`,
                status: "processed",
                amountMinor: String(amountMinor),
                currency
            };
        },

        signWebhookPayload(payloadObj) {
            const rawBody = Buffer.from(JSON.stringify(payloadObj), "utf8");
            return {
                rawBody,
                signatureHeader: "x-circleup-sandbox-signature",
                signature: signRawBody(rawBody)
            };
        },

        verifyWebhookSignature({ rawBody, headers }) {
            if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) return false;
            const sig = headers?.["x-circleup-sandbox-signature"] ?? headers?.["x-razorpay-signature"];
            if (typeof sig !== "string") return false;
            return timingSafeHexMatch(sig, signRawBody(rawBody));
        },

        parseWebhookEvent({ rawBody, headers }) {
            const payload = JSON.parse(rawBody.toString("utf8"));
            const eventId = String(headers?.["x-circleup-event-id"] ?? payload?.event_id ?? "").trim();
            const eventType = String(payload?.event_type ?? payload?.event ?? "").trim().toLowerCase();
            if (!eventId || !eventType) {
                throw new AppError(400, "INVALID_WEBHOOK_PAYLOAD", "Missing event_id or event_type");
            }
            const data = payload?.data || {};
            return {
                provider: "mock_sandbox",
                eventId,
                eventType,
                providerOrderId: data.provider_order_id ? String(data.provider_order_id).trim() : null,
                providerTransactionId: data.provider_transaction_id ? String(data.provider_transaction_id).trim() : null,
                providerRefundId: data.provider_refund_id ? String(data.provider_refund_id).trim() : null,
                amountMinor: data.amount_minor !== undefined ? String(data.amount_minor) : null,
                currency: data.currency ? String(data.currency).trim().toUpperCase() : null,
                payerUserId: data.payer_user_id ? String(data.payer_user_id).trim().toLowerCase() : null,
                failureCode: data.failure_code ? String(data.failure_code).slice(0, 64) : null,
                failureReason: data.failure_reason ? String(data.failure_reason).slice(0, 300) : null,
                occurredAt: payload.occurred_at ? new Date(payload.occurred_at) : new Date()
            };
        }
    };
}
