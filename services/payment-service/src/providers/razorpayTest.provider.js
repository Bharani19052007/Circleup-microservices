import crypto from "node:crypto";
import { AppError } from "../utils/errors.js";

function timingSafeHexMatch(actualHex, expectedHex) {
    if (typeof actualHex !== "string" || typeof expectedHex !== "string") return false;
    const a = actualHex.trim().toLowerCase();
    const b = expectedHex.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

const RAZORPAY_EVENT_MAP = {
    "payment.authorized": "payment.authorized",
    "payment.captured": "payment.captured",
    "order.paid": "payment.captured",
    "payment.failed": "payment.failed",
    "order.expired": "order.expired",
    "refund.created": "refund.pending",
    "refund.processed": "refund.processed",
    "refund.failed": "refund.failed"
};

/**
 * Razorpay TEST-MODE ONLY adapter for officially supported Orders/Webhooks/Refunds flows.
 * - Rejects live keys (must begin with rzp_test_).
 * - Does NOT implement peer-to-peer UPI transfers, Razorpay Route sub-merchant splitting,
 *   or automated payouts (those require merchant KYC, escrow/nodal compliance, and separate approval).
 */
export function createRazorpayTestProvider({
    keyId,
    keySecret,
    webhookSecret,
    fetchImpl = globalThis.fetch,
    apiBase = "https://api.razorpay.com/v1"
} = {}) {
    if (!keyId || !keyId.startsWith("rzp_test_")) {
        throw new AppError(500, "LIVE_KEY_REJECTED", "Razorpay adapter accepts ONLY rzp_test_ sandbox keys in Phase 12");
    }
    if (!keySecret || !webhookSecret) {
        throw new AppError(500, "RAZORPAY_CONFIG_INVALID", "RAZORPAY_TEST_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET are required");
    }

    const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`, "utf8").toString("base64")}`;

    return {
        name: "razorpay_test",
        sandboxMode: true,
        supportsRefunds: true,

        async createOrder({ paymentRequestId, attemptId, amountMinor, currency }) {
            const resp = await fetchImpl(`${apiBase}/orders`, {
                method: "POST",
                headers: {
                    Authorization: authHeader,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    amount: Number(amountMinor),
                    currency,
                    receipt: `cu_${String(attemptId).replace(/-/g, "").slice(0, 32)}`,
                    notes: {
                        payment_request_id: paymentRequestId,
                        mode: "circleup_test_mode"
                    }
                })
            });
            if (!resp.ok) {
                throw new AppError(502, "PROVIDER_ORDER_FAILED", "Razorpay test-mode order creation failed");
            }
            const body = await resp.json();
            return {
                provider: "razorpay_test",
                checkoutMode: "razorpay_test",
                providerOrderId: String(body.id),
                amountMinor: String(body.amount),
                currency: String(body.currency || currency).toUpperCase(),
                sandboxLabel: "RAZORPAY TEST MODE — MERCHANT CHECKOUT ONLY"
            };
        },

        async createRefund({ providerTransactionId, amountMinor, currency, idempotencyKey, reason }) {
            const resp = await fetchImpl(`${apiBase}/payments/${encodeURIComponent(providerTransactionId)}/refund`, {
                method: "POST",
                headers: {
                    Authorization: authHeader,
                    "Content-Type": "application/json",
                    "X-Payout-Idempotency": idempotencyKey
                },
                body: JSON.stringify({
                    amount: Number(amountMinor),
                    speed: "normal",
                    notes: { reason: reason || "CircleUp test-mode refund", idempotency_key: idempotencyKey }
                })
            });
            if (!resp.ok) {
                throw new AppError(502, "PROVIDER_REFUND_FAILED", "Razorpay test-mode refund request failed");
            }
            const body = await resp.json();
            return {
                provider: "razorpay_test",
                providerRefundId: String(body.id),
                status: body.status === "processed" ? "processed" : "pending",
                amountMinor: String(body.amount ?? amountMinor),
                currency: String(body.currency || currency).toUpperCase()
            };
        },

        verifyWebhookSignature({ rawBody, headers }) {
            if (!Buffer.isBuffer(rawBody) || rawBody.length === 0) return false;
            const sig = headers?.["x-razorpay-signature"];
            if (typeof sig !== "string") return false;
            const expected = crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
            return timingSafeHexMatch(sig, expected);
        },

        parseWebhookEvent({ rawBody, headers }) {
            const payload = JSON.parse(rawBody.toString("utf8"));
            const rawEvent = String(payload?.event || "").trim().toLowerCase();
            const mapped = RAZORPAY_EVENT_MAP[rawEvent];
            const eventId = String(headers?.["x-razorpay-event-id"] || "").trim();
            if (!eventId || !mapped) {
                throw new AppError(400, "UNSUPPORTED_WEBHOOK_EVENT", "Unsupported or missing Razorpay webhook event metadata");
            }
            const payEntity = payload?.payload?.payment?.entity || {};
            const ordEntity = payload?.payload?.order?.entity || {};
            const rfndEntity = payload?.payload?.refund?.entity || {};
            const createdSec = Number(payload?.created_at || 0);
            return {
                provider: "razorpay_test",
                eventId,
                eventType: mapped,
                providerOrderId: String(payEntity.order_id || ordEntity.id || "").trim() || null,
                providerTransactionId: String(payEntity.id || rfndEntity.payment_id || "").trim() || null,
                providerRefundId: String(rfndEntity.id || "").trim() || null,
                amountMinor: payEntity.amount !== undefined
                    ? String(payEntity.amount)
                    : rfndEntity.amount !== undefined
                    ? String(rfndEntity.amount)
                    : ordEntity.amount !== undefined
                    ? String(ordEntity.amount)
                    : null,
                currency: String(payEntity.currency || rfndEntity.currency || ordEntity.currency || "").trim().toUpperCase() || null,
                payerUserId: payEntity?.notes?.payer_user_id ? String(payEntity.notes.payer_user_id).toLowerCase() : null,
                failureCode: payEntity.error_code ? String(payEntity.error_code).slice(0, 64) : null,
                failureReason: payEntity.error_description ? String(payEntity.error_description).slice(0, 300) : null,
                occurredAt: createdSec > 0 ? new Date(createdSec * 1000) : new Date()
            };
        }
    };
}
