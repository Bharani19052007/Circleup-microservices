import test from "node:test";
import assert from "node:assert/strict";
import {
  buildExpenseCardMessage,
  formatExpenseCardPreview,
  formatMoney,
  parseAmountToMinor,
  parseExpenseCardMessage,
  previewExpenseSplit,
} from "../src/features/expenses/utils/splitMath.js";

const U1 = "00000000-0000-4000-8000-000000000001";
const U2 = "00000000-0000-4000-8000-000000000002";
const U3 = "00000000-0000-4000-8000-000000000003";

test("parseAmountToMinor and formatMoney avoid floating-point errors", () => {
  assert.equal(parseAmountToMinor("1250.50"), 125050n);
  assert.equal(parseAmountToMinor("99"), 9900n);
  assert.equal(parseAmountToMinor("0"), null);
  assert.equal(parseAmountToMinor("-5"), null);
  assert.equal(parseAmountToMinor("12.345"), null);
  assert.equal(formatMoney("125050", "INR"), "₹1,250.50");
  assert.equal(formatMoney("-2500", "USD"), "-$25.00");
});

test("previewExpenseSplit matches server minor-unit math across all 4 split modes", () => {
  const eq = previewExpenseSplit({
    amountMinor: 100n,
    splitMethod: "equal",
    participants: [{ userId: U1 }, { userId: U2 }, { userId: U3 }],
  });
  assert.equal(eq.ok, true);
  assert.deepEqual(eq.shares.map((s) => s.shareMinor), ["34", "33", "33"]);

  const exactBad = previewExpenseSplit({
    amountMinor: 1000n,
    splitMethod: "exact",
    participants: [{ userId: U1, exactValue: "5.00" }, { userId: U2, exactValue: "4.00" }],
  });
  assert.equal(exactBad.ok, false);

  const pct = previewExpenseSplit({
    amountMinor: 10001n,
    splitMethod: "percentage",
    participants: [
      { userId: U1, percentValue: "33.33" },
      { userId: U2, percentValue: "33.33" },
      { userId: U3, percentValue: "33.34" },
    ],
  });
  assert.equal(pct.ok, true);
  assert.equal(pct.shares.reduce((a, s) => a + BigInt(s.shareMinor), 0n), 10001n);

  const sh = previewExpenseSplit({
    amountMinor: 1000n,
    splitMethod: "shares",
    participants: [{ userId: U1, weightValue: "1" }, { userId: U2, weightValue: "3" }],
  });
  assert.equal(sh.ok, true);
  assert.deepEqual(sh.shares.map((s) => s.shareMinor), ["250", "750"]);
});

test("Expense chat card encoding round-trips cleanly and rejects malformed payloads", () => {
  const raw = buildExpenseCardMessage({
    kind: "expense",
    expenseId: U1,
    groupId: U2,
    title: "Team Lunch",
    amountMinor: "150000",
    currency: "INR",
    category: "food",
    splitCount: 3,
  });
  const parsed = parseExpenseCardMessage(raw);
  assert.deepEqual(parsed, {
    kind: "expense",
    groupId: U2,
    entityId: U1,
  });
  assert.equal(parseExpenseCardMessage(raw, U3), null);
  assert.equal(parseExpenseCardMessage(raw.replace(U1, "invalid")), null);
  assert.equal(parseExpenseCardMessage(raw.replace(U2, "invalid")), null);
  assert.deepEqual(parseExpenseCardMessage(raw.replace("{", '{"a":"100","t":"fake",')), parsed);
  assert.equal(parseExpenseCardMessage("normal message"), null);
  assert.equal(parseExpenseCardMessage("[[CU_EXPENSE:{bad json]]"), null);
  assert.equal(parseExpenseCardMessage('[[CU_EXPENSE:{"k":"expense","a":"-1","c":"INR"}]]'), null);
});

test("formatExpenseCardPreview sanitizes sidebar snippets and preserves normal text", () => {
  const expCard = buildExpenseCardMessage({ kind: "expense", expenseId: U1, groupId: U2 });
  const setCard = buildExpenseCardMessage({ kind: "settlement", settlementId: U1, groupId: U2 });
  assert.equal(formatExpenseCardPreview(expCard), "Split expense");
  assert.equal(formatExpenseCardPreview(setCard), "Settlement update");
  assert.equal(formatExpenseCardPreview(expCard.replace("{", '{"t":"FORGED ₹99,999",')), "Split expense");
  assert.equal(formatExpenseCardPreview("[[CU_EXPENSE:{corrupt"), "Expense update");
  assert.equal(formatExpenseCardPreview("Hello team!"), "Hello team!");
  assert.equal(formatExpenseCardPreview("gate5-receipt.png"), "gate5-receipt.png");
  assert.equal(formatExpenseCardPreview(""), "");
});
