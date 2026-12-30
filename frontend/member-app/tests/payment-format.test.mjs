import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPaymentCardMessage,
  formatPaymentCardPreview,
  parsePaymentCardMessage,
} from "../src/features/payments/utils/paymentFormat.js";

const G1 = "11111111-1111-4111-8111-111111111111";
const G2 = "22222222-2222-4222-8222-222222222222";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("Payment chat cards encode minimally, verify group scope, and reject forged metadata", () => {
  const encoded = buildPaymentCardMessage({ groupId: G1, paymentRequestId: P1 });
  assert.deepEqual(parsePaymentCardMessage(encoded, G1), { groupId: G1, entityId: P1 });
  assert.equal(parsePaymentCardMessage(encoded, G2), null);

  // Forged extra metadata fields must never be returned
  const forged = `[[CU_PAYMENT:${JSON.stringify({ g: G1, id: P1, t: "FAKE", a: "9999999", s: "confirmed" })}]]`;
  assert.deepEqual(parsePaymentCardMessage(forged, G1), { groupId: G1, entityId: P1 });

  // Malformed payloads fail safely
  assert.equal(parsePaymentCardMessage("[[CU_PAYMENT:{bad-json", G1), null);
  assert.equal(parsePaymentCardMessage("[[CU_PAYMENT:{}]]", G1), null);
});

test("formatPaymentCardPreview sanitizes sidebar snippets and preserves normal messages", () => {
  assert.equal(formatPaymentCardPreview("hello world"), "hello world");
  assert.equal(
    formatPaymentCardPreview(buildPaymentCardMessage({ groupId: G1, paymentRequestId: P1 })),
    "Sandbox payment request"
  );
  assert.equal(formatPaymentCardPreview("[[CU_PAYMENT:{corrupt"), "Payment update");
  assert.equal(
    formatPaymentCardPreview(`[[CU_PAYMENT:${JSON.stringify({ g: G1, id: P1, t: "FORGED", a: "99999" })}]]`),
    "Sandbox payment request"
  );
});
