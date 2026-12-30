import test from "node:test";
import assert from "node:assert/strict";
import { calculateExpenseSplit, parsePercentageToBps } from "../src/services/splitEngine.js";
import { computeGroupBalances } from "../src/services/balanceEngine.js";

const U1 = "00000000-0000-4000-8000-000000000001";
const U2 = "00000000-0000-4000-8000-000000000002";
const U3 = "00000000-0000-4000-8000-000000000003";

test("Equal split handles rounding deterministically and always sums exactly", () => {
    const res = calculateExpenseSplit({
        amountMinor: 100n,
        splitMethod: "equal",
        participants: [{ userId: U3 }, { userId: U1 }, { userId: U2 }]
    });
    assert.deepEqual(
        res.map((r) => [r.userId, r.shareMinor]),
        [[U1, "34"], [U2, "33"], [U3, "33"]]
    );
    const sum = res.reduce((a, r) => a + BigInt(r.shareMinor), 0n);
    assert.equal(sum, 100n);
});

test("Exact split accepts matching integer shares and rejects mismatches/negatives", () => {
    const ok = calculateExpenseSplit({
        amountMinor: 5000,
        splitMethod: "exact",
        participants: [
            { userId: U1, shareMinor: 3000 },
            { userId: U2, shareMinor: 2000 }
        ]
    });
    assert.equal(ok.reduce((a, r) => a + BigInt(r.shareMinor), 0n), 5000n);

    assert.throws(() => calculateExpenseSplit({
        amountMinor: 5000,
        splitMethod: "exact",
        participants: [{ userId: U1, shareMinor: 2500 }, { userId: U2, shareMinor: 2499 }]
    }), { code: "SPLIT_SUM_MISMATCH" });

    assert.throws(() => calculateExpenseSplit({
        amountMinor: 5000,
        splitMethod: "exact",
        participants: [{ userId: U1, shareMinor: -100 }, { userId: U2, shareMinor: 5100 }]
    }), { code: "INVALID_AMOUNT" });
});

test("Percentage split uses float-free basis points and Hamilton largest remainder", () => {
    assert.equal(parsePercentageToBps("33.33"), 3333);
    assert.equal(parsePercentageToBps("33.34"), 3334);
    assert.equal(parsePercentageToBps("100"), 10000);
    assert.throws(() => parsePercentageToBps("33.333"), { code: "INVALID_PERCENTAGE" });
    assert.throws(() => parsePercentageToBps("-5"), { code: "INVALID_PERCENTAGE" });

    const res = calculateExpenseSplit({
        amountMinor: 10001n,
        splitMethod: "percentage",
        participants: [
            { userId: U1, percentage: "33.33" },
            { userId: U2, percentage: "33.33" },
            { userId: U3, percentage: "33.34" }
        ]
    });
    assert.equal(res.reduce((a, r) => a + BigInt(r.shareMinor), 0n), 10001n);
    assert.equal(res.reduce((a, r) => a + r.percentageBps, 0), 10000);

    assert.throws(() => calculateExpenseSplit({
        amountMinor: 1000,
        splitMethod: "percentage",
        participants: [{ userId: U1, percentage: "50" }, { userId: U2, percentage: "49.99" }]
    }), { code: "INVALID_PERCENTAGE_TOTAL" });
});

test("Weighted share split preserves exact total and rejects invalid inputs", () => {
    const res = calculateExpenseSplit({
        amountMinor: 1000,
        splitMethod: "shares",
        participants: [
            { userId: U1, shareWeight: 1 },
            { userId: U2, shareWeight: 2 },
            { userId: U3, shareWeight: 3 }
        ]
    });
    assert.equal(res.reduce((a, r) => a + BigInt(r.shareMinor), 0n), 1000n);
    assert.deepEqual(res.map((r) => r.shareMinor), ["167", "333", "500"]);

    assert.throws(() => calculateExpenseSplit({ amountMinor: 0, splitMethod: "equal", participants: [{ userId: U1 }] }), { code: "INVALID_AMOUNT" });
    assert.throws(() => calculateExpenseSplit({ amountMinor: -50, splitMethod: "equal", participants: [{ userId: U1 }] }), { code: "INVALID_AMOUNT" });
    assert.throws(() => calculateExpenseSplit({ amountMinor: 100, splitMethod: "equal", participants: [{ userId: U1 }, { userId: U1 }] }), { code: "DUPLICATE_PARTICIPANT" });
    assert.throws(() => calculateExpenseSplit({ amountMinor: 100, splitMethod: "equal", participants: [] }), { code: "INVALID_PARTICIPANTS" });
    assert.throws(() => calculateExpenseSplit({ amountMinor: 100, splitMethod: "bogus", participants: [{ userId: U1 }] }), { code: "INVALID_SPLIT_METHOD" });
    assert.throws(() => calculateExpenseSplit({ amountMinor: 100, splitMethod: "shares", participants: [{ userId: U1, shareWeight: 0 }] }), { code: "INVALID_SHARE_WEIGHT" });
});

test("Balance engine isolates currencies, tracks partial/confirmed/pending settlements, and simplifies debts", () => {
    const balances = computeGroupBalances({
        expenses: [
            { id: "e1", paid_by: U1, amount_minor: "9000", currency: "INR", status: "active" },
            { id: "e2", paid_by: U2, amount_minor: "3000", currency: "INR", status: "active" },
            { id: "e3", paid_by: U3, amount_minor: "9999", currency: "INR", status: "voided" },
            { id: "e4", paid_by: U1, amount_minor: "2000", currency: "USD", status: "active" }
        ],
        participants: [
            { expense_id: "e1", user_id: U1, share_minor: "3000", is_included: true },
            { expense_id: "e1", user_id: U2, share_minor: "3000", is_included: true },
            { expense_id: "e1", user_id: U3, share_minor: "3000", is_included: true },
            { expense_id: "e2", user_id: U1, share_minor: "1500", is_included: true },
            { expense_id: "e2", user_id: U2, share_minor: "1500", is_included: true },
            { expense_id: "e4", user_id: U1, share_minor: "1000", is_included: true },
            { expense_id: "e4", user_id: U2, share_minor: "1000", is_included: true }
        ],
        settlements: [
            // Partial confirmed settlement: U3 pays U1 1000 paise (INR)
            { from_user_id: U3, to_user_id: U1, amount_minor: "1000", currency: "INR", status: "confirmed" },
            // Pending settlement does NOT alter confirmed net yet, tracked separately
            { from_user_id: U3, to_user_id: U1, amount_minor: "500", currency: "INR", status: "pending" },
            // Cancelled ignored
            { from_user_id: U2, to_user_id: U1, amount_minor: "5000", currency: "INR", status: "cancelled" }
        ]
    });

    assert.equal(balances.length, 2);
    const inr = balances.find((b) => b.currency === "INR");
    assert.equal(inr.totalSpentMinor, "12000");
    assert.equal(inr.activeExpenseCount, 2);
    assert.equal(inr.confirmedSettlementsMinor, "1000");
    assert.equal(inr.pendingSettlementsMinor, "500");

    // U1: paid 9000, owed 4500, settledIn 1000 => net +3500
    // U2: paid 3000, owed 4500 => net -1500
    // U3: paid 0, owed 3000, settledOut 1000 => net -2000 (pendingOut 500)
    const m1 = inr.members.find((m) => m.userId === U1);
    const m2 = inr.members.find((m) => m.userId === U2);
    const m3 = inr.members.find((m) => m.userId === U3);
    assert.equal(m1.netMinor, "3500");
    assert.equal(m2.netMinor, "-1500");
    assert.equal(m3.netMinor, "-2000");
    assert.equal(m3.pendingOutMinor, "500");
    assert.deepEqual(inr.simplifiedSettlements, [
        { fromUserId: U3, toUserId: U1, amountMinor: "2000", currency: "INR" },
        { fromUserId: U2, toUserId: U1, amountMinor: "1500", currency: "INR" }
    ]);

    const usd = balances.find((b) => b.currency === "USD");
    assert.equal(usd.totalSpentMinor, "2000");
    assert.deepEqual(usd.simplifiedSettlements, [
        { fromUserId: U2, toUserId: U1, amountMinor: "1000", currency: "USD" }
    ]);
});
