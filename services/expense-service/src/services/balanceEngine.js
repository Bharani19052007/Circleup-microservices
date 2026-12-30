/**
 * Exact BigInt balance ledger & greedy min-cash-flow simplification.
 * Computes strictly per currency (never mixes INR + USD).
 *
 * Sign convention:
 *   netMinor = paidMinor - owedMinor + confirmedSettledOutMinor - confirmedSettledInMinor
 *   positive netMinor => creditor (is owed money by the group)
 *   negative netMinor => debtor   (owes money to the group)
 */
export function computeGroupBalances({ expenses = [], participants = [], settlements = [] }) {
    const byCurrency = new Map();

    const ensureBucket = (currency) => {
        const cur = String(currency || "INR").trim().toUpperCase();
        if (!byCurrency.has(cur)) {
            byCurrency.set(cur, {
                currency: cur,
                totalSpentMinor: 0n,
                activeExpenseCount: 0,
                confirmedSettlementsMinor: 0n,
                pendingSettlementsMinor: 0n,
                members: new Map()
            });
        }
        return byCurrency.get(cur);
    };

    const ensureMember = (bucket, userId) => {
        const id = String(userId).toLowerCase();
        if (!bucket.members.has(id)) {
            bucket.members.set(id, {
                userId: id,
                paidMinor: 0n,
                owedMinor: 0n,
                settledOutMinor: 0n,
                settledInMinor: 0n,
                pendingOutMinor: 0n,
                pendingInMinor: 0n
            });
        }
        return bucket.members.get(id);
    };

    const activeExpenseById = new Map();
    for (const exp of expenses) {
        if (exp.status !== "active") continue;
        const amt = BigInt(exp.amount_minor ?? exp.amountMinor);
        const bucket = ensureBucket(exp.currency);
        bucket.totalSpentMinor += amt;
        bucket.activeExpenseCount += 1;
        const payer = ensureMember(bucket, exp.paid_by ?? exp.paidBy);
        payer.paidMinor += amt;
        activeExpenseById.set(exp.id, bucket);
    }

    for (const p of participants) {
        if (p.is_included === false || p.isIncluded === false) continue;
        const bucket = activeExpenseById.get(p.expense_id ?? p.expenseId);
        if (!bucket) continue;
        const share = BigInt(p.share_minor ?? p.shareMinor);
        const member = ensureMember(bucket, p.user_id ?? p.userId);
        member.owedMinor += share;
    }

    for (const s of settlements) {
        if (s.status === "cancelled") continue;
        const amt = BigInt(s.amount_minor ?? s.amountMinor);
        const bucket = ensureBucket(s.currency);
        const from = ensureMember(bucket, s.from_user_id ?? s.fromUserId);
        const to = ensureMember(bucket, s.to_user_id ?? s.toUserId);
        if (s.status === "confirmed") {
            bucket.confirmedSettlementsMinor += amt;
            from.settledOutMinor += amt;
            to.settledInMinor += amt;
        } else if (s.status === "pending") {
            bucket.pendingSettlementsMinor += amt;
            from.pendingOutMinor += amt;
            to.pendingInMinor += amt;
        }
    }

    const result = [];
    for (const [, bucket] of [...byCurrency.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const members = [...bucket.members.values()]
            .map((m) => {
                const netMinor = m.paidMinor - m.owedMinor + m.settledOutMinor - m.settledInMinor;
                return {
                    userId: m.userId,
                    paidMinor: m.paidMinor.toString(),
                    owedMinor: m.owedMinor.toString(),
                    settledOutMinor: m.settledOutMinor.toString(),
                    settledInMinor: m.settledInMinor.toString(),
                    pendingOutMinor: m.pendingOutMinor.toString(),
                    pendingInMinor: m.pendingInMinor.toString(),
                    netMinor: netMinor.toString(),
                    _net: netMinor
                };
            })
            .sort((a, b) => a.userId.localeCompare(b.userId));

        // Deterministic greedy min-cash-flow simplification
        const creditors = members
            .filter((m) => m._net > 0n)
            .map((m) => ({ userId: m.userId, remaining: m._net }))
            .sort((a, b) => (b.remaining !== a.remaining ? (b.remaining > a.remaining ? 1 : -1) : a.userId.localeCompare(b.userId)));

        const debtors = members
            .filter((m) => m._net < 0n)
            .map((m) => ({ userId: m.userId, remaining: -m._net }))
            .sort((a, b) => (b.remaining !== a.remaining ? (b.remaining > a.remaining ? 1 : -1) : a.userId.localeCompare(b.userId)));

        const suggestions = [];
        let ci = 0;
        let di = 0;
        while (ci < creditors.length && di < debtors.length) {
            const c = creditors[ci];
            const d = debtors[di];
            const transfer = c.remaining < d.remaining ? c.remaining : d.remaining;
            if (transfer > 0n) {
                suggestions.push({
                    fromUserId: d.userId,
                    toUserId: c.userId,
                    amountMinor: transfer.toString(),
                    currency: bucket.currency
                });
                c.remaining -= transfer;
                d.remaining -= transfer;
            }
            if (c.remaining === 0n) ci += 1;
            if (d.remaining === 0n) di += 1;
        }

        // Verify conservation invariant: net balances always sum to 0 exactly
        const sumNet = members.reduce((acc, m) => acc + m._net, 0n);
        if (sumNet !== 0n) {
            throw new Error(`BALANCE_CONSERVATION_VIOLATION for ${bucket.currency}: sum=${sumNet}`);
        }

        result.push({
            currency: bucket.currency,
            activeExpenseCount: bucket.activeExpenseCount,
            totalSpentMinor: bucket.totalSpentMinor.toString(),
            confirmedSettlementsMinor: bucket.confirmedSettlementsMinor.toString(),
            pendingSettlementsMinor: bucket.pendingSettlementsMinor.toString(),
            members: members.map(({ _net, ...rest }) => rest),
            simplifiedSettlements: suggestions
        });
    }

    return result;
}
