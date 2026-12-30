import { getPool, withServiceTransaction } from "../config/db.js";
import { computePollDelayMs } from "./outboxDispatcher.js";

/**
 * Durable Payment -> Expense reconciliation worker.
 * Uses FOR UPDATE SKIP LOCKED + lease_token fencing + exponential backoff & jitter
 * so crashes/timeouts between payment capture and Expense confirmation ALWAYS recover
 * idempotently without losing captures or creating duplicate settlements.
 */
export function createReconciliationWorker({
    pool,
    expenseClient,
    maxAttempts = 8,
    baseIdleMs = 1000,
    maxIdleMs = 10_000,
    baseErrorMs = 2000,
    maxErrorMs = 30_000
} = {}) {
    const query = (fn) => withServiceTransaction(pool ?? getPool(), fn);

    async function drain() {
        if (!expenseClient) return 0;

        const jobs = await query(async (client) => {
            const { rows } = await client.query(
                `WITH picked AS (
                    SELECT id FROM payment_service.payment_reconciliation_jobs
                    WHERE (status = 'pending' AND next_attempt_at <= now())
                       OR (status = 'leased' AND lease_expires_at <= now())
                    ORDER BY created_at, id
                    LIMIT 15
                    FOR UPDATE SKIP LOCKED
                )
                UPDATE payment_service.payment_reconciliation_jobs j
                SET status = 'leased',
                    lease_token = gen_random_uuid(),
                    lease_expires_at = now() + interval '30 seconds',
                    attempts = attempts + 1
                FROM picked
                WHERE picked.id = j.id
                RETURNING j.*`
            );
            return rows;
        });

        for (const job of jobs) {
            const p = job.payload || {};
            let status = "completed";
            let errCode = null;
            let expenseSettlementId = job.expense_settlement_id || p.expenseSettlementId || null;

            try {
                if (job.job_type === "confirm_settlement") {
                    const res = await expenseClient.confirmVerifiedPaymentSettlement({
                        paymentTransactionId: job.payment_transaction_id,
                        groupId: job.group_id,
                        expenseSettlementId,
                        payerUserId: p.payerUserId,
                        recipientUserId: p.recipientUserId,
                        amountMinor: String(p.amountMinor),
                        currency: p.currency,
                        provider: p.provider,
                        providerTransactionId: p.providerTransactionId,
                        sandboxMode: Boolean(p.sandboxMode),
                        verificationSource: p.verificationSource || (p.sandboxMode ? "mock_sandbox" : "verified_provider")
                    });
                    expenseSettlementId = res?.settlement_id || res?.settlementId || expenseSettlementId;
                } else if (job.job_type === "refund_compensation") {
                    if (!expenseClient.recordPaymentRefundCompensation) {
                        throw Object.assign(new Error("Refund compensation RPC unavailable"), { code: "RPC_UNAVAILABLE" });
                    }
                    await expenseClient.recordPaymentRefundCompensation({
                        refundId: job.refund_id,
                        paymentTransactionId: job.payment_transaction_id,
                        groupId: job.group_id,
                        expenseSettlementId,
                        amountMinor: String(p.amountMinor),
                        currency: p.currency,
                        provider: p.provider,
                        providerRefundId: p.providerRefundId,
                        reason: p.reason || "",
                        sandboxMode: Boolean(p.sandboxMode)
                    });
                }
            } catch (err) {
                errCode = String(err?.code || "EXPENSE_SYNC_FAILED").slice(0, 64);
                status = job.attempts >= maxAttempts ? "failed" : "pending";
            }

            await query(async (client) => {
                const updated = await client.query(
                    `UPDATE payment_service.payment_reconciliation_jobs
                     SET status = $3,
                         lease_token = NULL,
                         lease_expires_at = NULL,
                         last_error = $4,
                         completed_at = CASE WHEN $3 = 'completed' THEN now() END,
                         next_attempt_at = now() + make_interval(secs => $5)
                     WHERE id = $1 AND lease_token = $2 AND status = 'leased' AND lease_expires_at > now()
                     RETURNING id`,
                    [job.id, job.lease_token, status, errCode, Math.min(300, 2 ** job.attempts)]
                );
                // Only update transaction sync state if THIS worker still holds the live lease!
                if (updated.rows.length > 0 && job.job_type === "confirm_settlement") {
                    const syncStatus = status === "completed" ? "synced" : status === "failed" ? "failed" : "pending";
                    await client.query(
                        `UPDATE payment_service.payment_transactions
                         SET settlement_sync_status = $2,
                             settlement_confirmed_at = CASE WHEN $2 = 'synced' THEN COALESCE(settlement_confirmed_at, now()) ELSE settlement_confirmed_at END
                         WHERE id = $1`,
                        [job.payment_transaction_id, syncStatus]
                    );
                    if (status !== "pending") {
                        await client.query(
                            `INSERT INTO payment_service.payment_event_outbox (group_id, event_type, payload)
                             VALUES ($1, $2, $3)`,
                            [
                                job.group_id,
                                status === "completed" ? "payment.settlement_synced" : "payment.settlement_sync_failed",
                                JSON.stringify({ paymentTransactionId: job.payment_transaction_id, expenseSettlementId, error: errCode })
                            ]
                        );
                    }
                }
            });
        }
        return jobs.length;
    }

    let timer = null;
    let running = null;
    let stopped = false;
    let idleSteps = 0;
    let errorSteps = 0;

    function schedule(delayMs) {
        if (stopped) return;
        timer = setTimeout(tick, delayMs);
        if (typeof timer.unref === "function") timer.unref();
    }

    function tick() {
        if (stopped) return;
        running ??= drain()
            .then((drained) => {
                errorSteps = 0;
                idleSteps = drained > 0 ? 0 : Math.min(idleSteps + 1, 5);
                return computePollDelayMs({ drained, idleSteps, errorSteps: 0, baseIdleMs, maxIdleMs, baseErrorMs, maxErrorMs });
            })
            .catch(() => {
                errorSteps = Math.min(errorSteps + 1, 6);
                idleSteps = 0;
                return computePollDelayMs({ drained: 0, idleSteps: 0, errorSteps, baseIdleMs, maxIdleMs, baseErrorMs, maxErrorMs });
            })
            .then((delay) => {
                running = null;
                schedule(delay);
            });
    }

    return {
        drain,
        start() {
            if (!stopped && (timer || running)) return;
            stopped = false;
            tick();
        },
        async stop() {
            stopped = true;
            clearTimeout(timer);
            timer = null;
            if (running) await running;
        }
    };
}
