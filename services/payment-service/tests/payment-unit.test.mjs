import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parsePositiveMinor, normalizeCurrency, normalizeUuid } from "../src/utils/errors.js";
import { canTransitionRequest, evaluateAttemptEventOrdering, isRequestCancellable } from "../src/services/paymentStateMachine.js";
import { createMockSandboxProvider } from "../src/providers/mockSandbox.provider.js";
import { createRazorpayTestProvider } from "../src/providers/razorpayTest.provider.js";
import { computePollDelayMs, currentRevision, localSink } from "../src/services/outboxDispatcher.js";

test("Amount, currency, and UUID validation enforce strict integer minor units", () => {
    assert.equal(parsePositiveMinor("125050"), 125050n);
    assert.equal(parsePositiveMinor(500), 500n);
    assert.throws(() => parsePositiveMinor(12.5), /integer/);
    assert.throws(() => parsePositiveMinor("12.50"), /integer/);
    assert.throws(() => parsePositiveMinor(0), /positive/);
    assert.throws(() => parsePositiveMinor("-100"), /integer/);
    assert.equal(normalizeCurrency("inr"), "INR");
    assert.throws(() => normalizeCurrency("RUPEE"), /3-letter/);
    assert.throws(() => normalizeUuid("not-a-uuid"), /UUID/);
});

test("State machine blocks downgrades and out-of-order transitions", () => {
    assert.equal(canTransitionRequest("pending", "confirmed"), true);
    assert.equal(canTransitionRequest("confirmed", "cancelled"), false);
    assert.equal(canTransitionRequest("confirmed", "refunded"), true);
    assert.equal(canTransitionRequest("refunded", "confirmed"), false);
    assert.equal(isRequestCancellable("pending"), true);
    assert.equal(isRequestCancellable("confirmed"), false);

    assert.equal(evaluateAttemptEventOrdering("created", "authorized"), "apply");
    assert.equal(evaluateAttemptEventOrdering("authorized", "captured"), "apply");
    assert.equal(evaluateAttemptEventOrdering("captured", "failed"), "stale");
    assert.equal(evaluateAttemptEventOrdering("captured", "authorized"), "stale");
    assert.equal(evaluateAttemptEventOrdering("failed", "captured"), "apply");
    assert.equal(evaluateAttemptEventOrdering("failed", "expired"), "stale");
    assert.equal(evaluateAttemptEventOrdering("captured", "captured"), "duplicate");
});

test("Mock sandbox provider signs raw bytes and detects whitespace/payload tampering", () => {
    const provider = createMockSandboxProvider({ webhookSecret: "sandbox-secret-0123456789abcdef" });
    const signed = provider.signWebhookPayload({ event_id: "evt_1", event_type: "payment.captured", data: { amount_minor: "5000" } });
    assert.equal(provider.verifyWebhookSignature({ rawBody: signed.rawBody, headers: { [signed.signatureHeader]: signed.signature } }), true);

    const tamperedWhitespace = Buffer.from(signed.rawBody.toString("utf8") + " ");
    assert.equal(provider.verifyWebhookSignature({ rawBody: tamperedWhitespace, headers: { [signed.signatureHeader]: signed.signature } }), false);
    assert.equal(provider.verifyWebhookSignature({ rawBody: signed.rawBody, headers: {} }), false);
});

test("Razorpay test-mode adapter rejects live keys and verifies X-Razorpay-Signature on raw body", async () => {
    assert.throws(() => createRazorpayTestProvider({ keyId: "rzp_live_123", keySecret: "s", webhookSecret: "w" }), /rzp_test_/);

    const webhookSecret = "rzp-test-webhook-secret-12345";
    const mockFetch = async (url, init) => {
        if (url.endsWith("/orders")) {
            const body = JSON.parse(init.body);
            assert.equal(body.amount, 10000);
            return new Response(JSON.stringify({ id: "order_test_abc", amount: 10000, currency: "INR" }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: "rfnd_test_xyz", status: "processed", amount: 10000, currency: "INR" }), { status: 200 });
    };
    const rzp = createRazorpayTestProvider({ keyId: "rzp_test_demo", keySecret: "sec", webhookSecret, fetchImpl: mockFetch });
    const ord = await rzp.createOrder({ paymentRequestId: "req1", attemptId: "11111111-1111-4111-8111-111111111111", amountMinor: "10000", currency: "INR" });
    assert.equal(ord.providerOrderId, "order_test_abc");

    const rfnd = await rzp.createRefund({ providerTransactionId: "pay_test_1", amountMinor: "10000", currency: "INR", idempotencyKey: "idem_1", reason: "test" });
    assert.equal(rfnd.providerRefundId, "rfnd_test_xyz");

    const rawBody = Buffer.from(JSON.stringify({
        event: "order.paid",
        created_at: Math.floor(Date.now() / 1000),
        payload: { payment: { entity: { id: "pay_test_1", order_id: "order_test_abc", amount: 10000, currency: "INR" } } }
    }));
    const sig = crypto.createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
    assert.equal(rzp.verifyWebhookSignature({ rawBody, headers: { "x-razorpay-signature": sig } }), true);
    assert.equal(rzp.verifyWebhookSignature({ rawBody, headers: { "x-razorpay-signature": "0".repeat(64) } }), false);
    const parsed = rzp.parseWebhookEvent({ rawBody, headers: { "x-razorpay-event-id": "evt_rzp_1" } });
    assert.equal(parsed.eventType, "payment.captured");
    assert.equal(parsed.providerTransactionId, "pay_test_1");
});

test("Outbox polling delay applies bounded exponential backoff and jitter", async () => {
    const idle0 = computePollDelayMs({ drained: 0, idleSteps: 0, random: () => 0.5 });
    const idle5 = computePollDelayMs({ drained: 0, idleSteps: 5, random: () => 0.5 });
    const err3 = computePollDelayMs({ errorSteps: 3, random: () => 0.5 });
    const err9 = computePollDelayMs({ errorSteps: 9, random: () => 1.0 });
    assert.equal(idle0, 1000);
    assert.equal(idle5, 10_000);
    assert.equal(err3, 8000);
    assert.ok(err9 <= 36_000);

    const g1 = crypto.randomUUID();
    const e1 = crypto.randomUUID();
    await localSink.publish({ id: e1, group_id: g1 });
    assert.equal(currentRevision(g1), e1);
});
