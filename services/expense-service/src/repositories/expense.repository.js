/**
 * PostgreSQL repository for expense_service schema.
 * Always executes inside a transaction-scoped RLS client (withGroupTransaction / withServiceTransaction).
 */

const EXPENSE_COLS = `
    id, group_id, created_by, paid_by, description, category,
    amount_minor, currency, split_method, expense_date, status,
    version, client_expense_id, receipt_media_id, notes,
    created_at, updated_at, voided_at, voided_by, void_reason
`;

const PARTICIPANT_COLS = `
    id, expense_id, group_id, user_id, share_minor, percentage_bps, share_weight, is_included, created_at
`;

const SETTLEMENT_COLS = `
    id, group_id, from_user_id, to_user_id, amount_minor, currency,
    method, reference_note, status, created_by, confirmed_by, confirmed_at,
    cancelled_by, cancelled_at, cancel_reason, client_settlement_id, version,
    created_at, updated_at
`;

export function createExpenseRepository() {
    return {
        async lockGroup(client, groupId) {
            await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [groupId]);
        },

        async findExpenseByIdempotency(client, { groupId, createdBy, clientExpenseId }) {
            const { rows } = await client.query(
                `SELECT ${EXPENSE_COLS} FROM expense_service.expenses
                 WHERE group_id = $1 AND created_by = $2 AND client_expense_id = $3`,
                [groupId, createdBy, clientExpenseId]
            );
            return rows[0] || null;
        },

        async insertExpense(client, exp) {
            const { rows } = await client.query(
                `INSERT INTO expense_service.expenses (
                    group_id, created_by, paid_by, description, category,
                    amount_minor, currency, split_method, expense_date,
                    client_expense_id, receipt_media_id, notes
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
                RETURNING ${EXPENSE_COLS}`,
                [
                    exp.groupId,
                    exp.createdBy,
                    exp.paidBy,
                    exp.description,
                    exp.category,
                    exp.amountMinor,
                    exp.currency,
                    exp.splitMethod,
                    exp.expenseDate,
                    exp.clientExpenseId,
                    exp.receiptMediaId ?? null,
                    exp.notes ?? null
                ]
            );
            return rows[0];
        },

        async replaceParticipants(client, { expenseId, groupId, participants }) {
            await client.query(
                `DELETE FROM expense_service.expense_participants WHERE expense_id = $1 AND group_id = $2`,
                [expenseId, groupId]
            );
            const inserted = [];
            for (const p of participants) {
                const { rows } = await client.query(
                    `INSERT INTO expense_service.expense_participants (
                        expense_id, group_id, user_id, share_minor, percentage_bps, share_weight, is_included
                    ) VALUES ($1,$2,$3,$4,$5,$6,$7)
                    RETURNING ${PARTICIPANT_COLS}`,
                    [
                        expenseId,
                        groupId,
                        p.userId,
                        p.shareMinor,
                        p.percentageBps ?? null,
                        p.shareWeight ?? null,
                        p.isIncluded !== false
                    ]
                );
                inserted.push(rows[0]);
            }
            return inserted;
        },

        async getExpenseById(client, expenseId, { forUpdate = false } = {}) {
            const lock = forUpdate ? " FOR UPDATE" : "";
            const { rows } = await client.query(
                `SELECT ${EXPENSE_COLS} FROM expense_service.expenses WHERE id = $1${lock}`,
                [expenseId]
            );
            return rows[0] || null;
        },

        async findExpenseGroupId(client, expenseId) {
            const { rows } = await client.query(
                `SELECT group_id FROM expense_service.expenses WHERE id = $1`,
                [expenseId]
            );
            return rows[0]?.group_id || null;
        },

        async getParticipantsByExpenseIds(client, expenseIds) {
            if (!expenseIds.length) return [];
            const { rows } = await client.query(
                `SELECT ${PARTICIPANT_COLS} FROM expense_service.expense_participants
                 WHERE expense_id = ANY($1::uuid[])
                 ORDER BY user_id ASC`,
                [expenseIds]
            );
            return rows;
        },

        async getReceiptsByExpenseId(client, expenseId) {
            const { rows } = await client.query(
                `SELECT id, expense_id, group_id, media_id, uploaded_by, file_name, mime_type, file_size_bytes, created_at
                 FROM expense_service.expense_receipts
                 WHERE expense_id = $1 AND removed_at IS NULL
                 ORDER BY created_at ASC`,
                [expenseId]
            );
            return rows;
        },

        async getAuditByEntity(client, entityType, entityId) {
            const { rows } = await client.query(
                `SELECT id, group_id, entity_type, entity_id, action, actor_id, before_state, after_state, created_at
                 FROM expense_service.expense_audit_logs
                 WHERE entity_type = $1 AND entity_id = $2
                 ORDER BY created_at ASC`,
                [entityType, entityId]
            );
            return rows;
        },

        async listExpenses(client, { groupId, category, payerId, status, currency, fromDate, toDate, limit, offset }) {
            const conds = ["group_id = $1"];
            const vals = [groupId];
            if (category) { vals.push(category); conds.push(`category = $${vals.length}`); }
            if (payerId) { vals.push(payerId); conds.push(`paid_by = $${vals.length}`); }
            if (status) { vals.push(status); conds.push(`status = $${vals.length}`); }
            if (currency) { vals.push(currency); conds.push(`currency = $${vals.length}`); }
            if (fromDate) { vals.push(fromDate); conds.push(`expense_date >= $${vals.length}`); }
            if (toDate) { vals.push(toDate); conds.push(`expense_date <= $${vals.length}`); }
            const where = conds.join(" AND ");
            const countRes = await client.query(
                `SELECT COUNT(*)::int AS total FROM expense_service.expenses WHERE ${where}`,
                vals
            );
            vals.push(limit, offset);
            const { rows } = await client.query(
                `SELECT ${EXPENSE_COLS} FROM expense_service.expenses
                 WHERE ${where}
                 ORDER BY expense_date DESC, created_at DESC, id DESC
                 LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
                vals
            );
            return { rows, total: countRes.rows[0].total };
        },

        async updateExpense(client, { expenseId, expectedVersion, patch }) {
            const { rows } = await client.query(
                `UPDATE expense_service.expenses
                 SET description = $3,
                     category = $4,
                     paid_by = $5,
                     amount_minor = $6,
                     currency = $7,
                     split_method = $8,
                     expense_date = $9,
                     notes = $10,
                     version = version + 1,
                     updated_at = NOW()
                 WHERE id = $1 AND version = $2 AND status = 'active'
                 RETURNING ${EXPENSE_COLS}`,
                [
                    expenseId,
                    expectedVersion,
                    patch.description,
                    patch.category,
                    patch.paidBy,
                    patch.amountMinor,
                    patch.currency,
                    patch.splitMethod,
                    patch.expenseDate,
                    patch.notes ?? null
                ]
            );
            return rows[0] || null;
        },

        async voidExpense(client, { expenseId, expectedVersion, actorId, reason }) {
            const params = [expenseId, actorId, reason ?? null];
            let versionClause = "";
            if (expectedVersion !== null && expectedVersion !== undefined) {
                params.push(expectedVersion);
                versionClause = ` AND version = $${params.length}`;
            }
            const { rows } = await client.query(
                `UPDATE expense_service.expenses
                 SET status = 'voided',
                     voided_at = NOW(),
                     voided_by = $2,
                     void_reason = $3,
                     version = version + 1,
                     updated_at = NOW()
                 WHERE id = $1 AND status = 'active'${versionClause}
                 RETURNING ${EXPENSE_COLS}`,
                params
            );
            return rows[0] || null;
        },

        async removeReceipt(client, receipt, actor) {
            await client.query(`UPDATE expense_service.expense_receipts SET removed_by=$2, removed_at=now()
                WHERE id=$1 AND removed_at IS NULL`, [receipt.id, actor]);
            await client.query(`UPDATE expense_service.expenses SET receipt_media_id=NULL, updated_at=now()
                WHERE id=$1 AND receipt_media_id=$2`, [receipt.expense_id, receipt.media_id]);
        },

        async attachReceipt(client, { expenseId, groupId, mediaId, uploadedBy, fileName, mimeType, fileSizeBytes }) {
            const { rows } = await client.query(
                `INSERT INTO expense_service.expense_receipts (
                    expense_id, group_id, media_id, uploaded_by, file_name, mime_type, file_size_bytes
                ) VALUES ($1,$2,$3,$4,$5,$6,$7)
                ON CONFLICT (expense_id, media_id) DO NOTHING
                RETURNING id, expense_id, group_id, media_id, uploaded_by, file_name, mime_type, file_size_bytes, created_at`,
                [expenseId, groupId, mediaId, uploadedBy, fileName, mimeType, fileSizeBytes]
            );
            if (!rows.length) return null;
            await client.query(
                `UPDATE expense_service.expenses SET receipt_media_id = COALESCE(receipt_media_id, $2), updated_at = NOW() WHERE id = $1`,
                [expenseId, mediaId]
            );
            return rows[0];
        },

        async loadAllActiveForBalances(client, groupId, currency = null) {
            const eVals = [groupId];
            let eCur = "";
            if (currency) { eVals.push(currency); eCur = ` AND currency = $2`; }
            const expenses = (await client.query(
                `SELECT id, group_id, paid_by, amount_minor, currency, status FROM expense_service.expenses
                 WHERE group_id = $1 AND status = 'active'${eCur}`,
                eVals
            )).rows;
            const expenseIds = expenses.map((e) => e.id);
            const participants = expenseIds.length
                ? (await client.query(
                    `SELECT expense_id, user_id, share_minor, is_included FROM expense_service.expense_participants
                     WHERE expense_id = ANY($1::uuid[]) AND is_included = TRUE`,
                    [expenseIds]
                )).rows
                : [];
            const sVals = [groupId];
            let sCur = "";
            if (currency) { sVals.push(currency); sCur = ` AND currency = $2`; }
            const settlements = (await client.query(
                `SELECT id, from_user_id, to_user_id, amount_minor, currency, status FROM expense_service.expense_settlements
                 WHERE group_id = $1 AND status IN ('pending', 'confirmed')${sCur}`,
                sVals
            )).rows;
            return { expenses, participants, settlements };
        },

        async findSettlementByIdempotency(client, { groupId, createdBy, clientSettlementId }) {
            const { rows } = await client.query(
                `SELECT ${SETTLEMENT_COLS} FROM expense_service.expense_settlements
                 WHERE group_id = $1 AND created_by = $2 AND client_settlement_id = $3`,
                [groupId, createdBy, clientSettlementId]
            );
            return rows[0] || null;
        },

        async findSettlementGroupId(client, settlementId) {
            const { rows } = await client.query(
                `SELECT group_id FROM expense_service.expense_settlements WHERE id = $1`,
                [settlementId]
            );
            return rows[0]?.group_id || null;
        },

        async getSettlementById(client, settlementId, { forUpdate = false } = {}) {
            const lock = forUpdate ? " FOR UPDATE" : "";
            const { rows } = await client.query(
                `SELECT ${SETTLEMENT_COLS} FROM expense_service.expense_settlements WHERE id = $1${lock}`,
                [settlementId]
            );
            return rows[0] || null;
        },

        async insertSettlement(client, s) {
            const { rows } = await client.query(
                `INSERT INTO expense_service.expense_settlements (
                    group_id, from_user_id, to_user_id, amount_minor, currency,
                    method, reference_note, status, created_by, client_settlement_id
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9)
                RETURNING ${SETTLEMENT_COLS}`,
                [
                    s.groupId,
                    s.fromUserId,
                    s.toUserId,
                    s.amountMinor,
                    s.currency,
                    s.method,
                    s.referenceNote ?? null,
                    s.createdBy,
                    s.clientSettlementId
                ]
            );
            return rows[0];
        },

        async confirmSettlement(client, { settlementId, confirmedBy }) {
            const { rows } = await client.query(
                `UPDATE expense_service.expense_settlements
                 SET status = 'confirmed',
                     confirmed_by = $2,
                     confirmed_at = NOW(),
                     version = version + 1,
                     updated_at = NOW()
                 WHERE id = $1 AND status = 'pending'
                 RETURNING ${SETTLEMENT_COLS}`,
                [settlementId, confirmedBy]
            );
            return rows[0] || null;
        },

        async cancelSettlement(client, { settlementId, cancelledBy, reason }) {
            const { rows } = await client.query(
                `UPDATE expense_service.expense_settlements
                 SET status = 'cancelled',
                     cancelled_by = $2,
                     cancelled_at = NOW(),
                     cancel_reason = $3,
                     version = version + 1,
                     updated_at = NOW()
                 WHERE id = $1 AND status = 'pending'
                 RETURNING ${SETTLEMENT_COLS}`,
                [settlementId, cancelledBy, reason ?? null]
            );
            return rows[0] || null;
        },

        async listSettlements(client, { groupId, status, currency, limit, offset }) {
            const conds = ["group_id = $1"];
            const vals = [groupId];
            if (status) { vals.push(status); conds.push(`status = $${vals.length}`); }
            if (currency) { vals.push(currency); conds.push(`currency = $${vals.length}`); }
            const where = conds.join(" AND ");
            const countRes = await client.query(
                `SELECT COUNT(*)::int AS total FROM expense_service.expense_settlements WHERE ${where}`,
                vals
            );
            vals.push(limit, offset);
            const { rows } = await client.query(
                `SELECT ${SETTLEMENT_COLS} FROM expense_service.expense_settlements
                 WHERE ${where}
                 ORDER BY created_at DESC, id DESC
                 LIMIT $${vals.length - 1} OFFSET $${vals.length}`,
                vals
            );
            return { rows, total: countRes.rows[0].total };
        },

        async listGroupHistory(client, { groupId, limit, offset }) {
            const countRes = await client.query(
                `SELECT COUNT(*)::int AS total FROM expense_service.expense_audit_logs WHERE group_id = $1`,
                [groupId]
            );
            const { rows } = await client.query(
                `SELECT id, group_id, entity_type, entity_id, action, actor_id, before_state, after_state, created_at
                 FROM expense_service.expense_audit_logs
                 WHERE group_id = $1
                 ORDER BY created_at DESC, id DESC
                 LIMIT $2 OFFSET $3`,
                [groupId, limit, offset]
            );
            return { rows, total: countRes.rows[0].total };
        },

        async insertAuditLog(client, { groupId, entityType, entityId, action, actorId, beforeState = null, afterState = null }) {
            const { rows } = await client.query(
                `INSERT INTO expense_service.expense_audit_logs (
                    group_id, entity_type, entity_id, action, actor_id, before_state, after_state
                ) VALUES ($1,$2,$3,$4,$5,$6,$7)
                RETURNING id, created_at`,
                [
                    groupId,
                    entityType,
                    entityId,
                    action,
                    actorId,
                    beforeState ? JSON.stringify(beforeState) : null,
                    afterState ? JSON.stringify(afterState) : null
                ]
            );
            return rows[0];
        },

        async insertOutboxEvent(client, { groupId, eventType, payload }) {
            const { rows } = await client.query(
                `INSERT INTO expense_service.expense_event_outbox (group_id, event_type, payload)
                 VALUES ($1,$2,$3)
                 RETURNING id, status`,
                [groupId, eventType, JSON.stringify(payload)]
            );
            return rows[0];
        },

        async getGroupSummaryForGrpc(client, { groupId, currency }) {
            const eRes = await client.query(
                `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(amount_minor), 0)::bigint AS total
                 FROM expense_service.expenses
                 WHERE group_id = $1 AND status = 'active' AND currency = $2`,
                [groupId, currency]
            );
            const sRes = await client.query(
                `SELECT COALESCE(SUM(amount_minor), 0)::bigint AS total
                 FROM expense_service.expense_settlements
                 WHERE group_id = $1 AND status = 'confirmed' AND currency = $2`,
                [groupId, currency]
            );
            return {
                group_id: groupId,
                currency,
                active_expense_count: eRes.rows[0].cnt,
                total_spent_minor: eRes.rows[0].total.toString(),
                confirmed_settlements_minor: sRes.rows[0].total.toString()
            };
        },

        async findGroupsForUser(client, userId, groupId = null) {
            if (groupId) return [groupId];
            const { rows } = await client.query(
                `SELECT DISTINCT group_id FROM (
                    SELECT group_id FROM expense_service.expenses WHERE paid_by = $1 AND status = 'active'
                    UNION
                    SELECT group_id FROM expense_service.expense_participants WHERE user_id = $1 AND is_included = TRUE
                    UNION
                    SELECT group_id FROM expense_service.expense_settlements WHERE (from_user_id = $1 OR to_user_id = $1) AND status = 'confirmed'
                ) g`,
                [userId]
            );
            return rows.map((r) => r.group_id);
        },

        // Single-round-trip balance net check across one or all groups (avoids 1 + 3N serial RTTs).
        async countUserUnsettledGroups(client, userId, groupId = null) {
            const params = [userId];
            let groupFilter = "";
            if (groupId) {
                params.push(groupId);
                groupFilter = " AND group_id = $2";
            }
            const { rows } = await client.query(
                `WITH movements AS (
                    SELECT group_id, currency, amount_minor::numeric AS delta
                    FROM expense_service.expenses
                    WHERE status = 'active' AND paid_by = $1${groupFilter}
                    UNION ALL
                    SELECT e.group_id, e.currency, -p.share_minor::numeric AS delta
                    FROM expense_service.expense_participants p
                    INNER JOIN expense_service.expenses e ON e.id = p.expense_id AND e.group_id = p.group_id
                    WHERE e.status = 'active' AND p.is_included = TRUE AND p.user_id = $1${groupId ? " AND e.group_id = $2" : ""}
                    UNION ALL
                    SELECT group_id, currency, amount_minor::numeric AS delta
                    FROM expense_service.expense_settlements
                    WHERE status IN ('pending', 'confirmed') AND from_user_id = $1${groupFilter}
                    UNION ALL
                    SELECT group_id, currency, -amount_minor::numeric AS delta
                    FROM expense_service.expense_settlements
                    WHERE status IN ('pending', 'confirmed') AND to_user_id = $1${groupFilter}
                ),
                per_group_currency AS (
                    SELECT group_id, currency, SUM(delta) AS net
                    FROM movements
                    GROUP BY group_id, currency
                    HAVING SUM(delta) <> 0
                )
                SELECT COUNT(DISTINCT group_id)::int AS unsettled_groups_count
                FROM per_group_currency`,
                params
            );
            return rows[0]?.unsettled_groups_count ?? 0;
        },

        async recordAccountLifecycleEvent(client, { eventId, userId, status, accountVersion, occurredAt }) {
            await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [userId]);
            const dup = await client.query(
                `SELECT event_id FROM expense_service.account_lifecycle_events WHERE event_id = $1`,
                [eventId]
            );
            if (dup.rows.length > 0) {
                return { accepted: true, duplicate: true, stale: false };
            }

            const cur = await client.query(
                `SELECT account_version FROM expense_service.account_lifecycle_state WHERE user_id = $1 FOR UPDATE`,
                [userId]
            );
            if (cur.rows.length > 0 && BigInt(accountVersion) <= BigInt(cur.rows[0].account_version)) {
                await client.query(
                    `INSERT INTO expense_service.account_lifecycle_events (event_id, user_id, status, account_version, occurred_at)
                     VALUES ($1,$2,$3,$4,$5) ON CONFLICT (event_id) DO NOTHING`,
                    [eventId, userId, status, accountVersion, occurredAt]
                );
                return { accepted: true, duplicate: false, stale: true };
            }

            await client.query(
                `INSERT INTO expense_service.account_lifecycle_state (user_id, status, account_version, last_event_id, occurred_at, updated_at)
                 VALUES ($1,$2,$3,$4,$5,NOW())
                 ON CONFLICT (user_id) DO UPDATE SET
                    status = EXCLUDED.status,
                    account_version = EXCLUDED.account_version,
                    last_event_id = EXCLUDED.last_event_id,
                    occurred_at = EXCLUDED.occurred_at,
                    updated_at = NOW()`,
                [userId, status, accountVersion, eventId, occurredAt]
            );
            await client.query(
                `INSERT INTO expense_service.account_lifecycle_events (event_id, user_id, status, account_version, occurred_at)
                 VALUES ($1,$2,$3,$4,$5)`,
                [eventId, userId, status, accountVersion, occurredAt]
            );
            return { accepted: true, duplicate: false, stale: false };
        },

        async findSettlementByExternalPaymentTxId(client, externalPaymentTxId) {
            const { rows } = await client.query(
                `SELECT ${SETTLEMENT_COLS}, external_payment_tx_id, external_provider_tx_id, payment_source, sandbox_mode
                 FROM expense_service.expense_settlements
                 WHERE external_payment_tx_id = $1 LIMIT 1`,
                [externalPaymentTxId]
            );
            return rows[0] || null;
        },

        async insertConfirmedPaymentSettlement(client, s) {
            const { rows } = await client.query(
                `INSERT INTO expense_service.expense_settlements (
                    group_id, from_user_id, to_user_id, amount_minor, currency,
                    method, reference_note, status, created_by, confirmed_by, confirmed_at,
                    client_settlement_id, external_payment_tx_id, external_provider_tx_id,
                    payment_source, sandbox_mode
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,'confirmed',$8,$9,NOW(),$10,$11,$12,$13,$14)
                RETURNING ${SETTLEMENT_COLS}, external_payment_tx_id, external_provider_tx_id, payment_source, sandbox_mode`,
                [
                    s.groupId, s.fromUserId, s.toUserId, s.amountMinor, s.currency,
                    s.method, s.referenceNote ?? null, s.createdBy, s.confirmedBy,
                    s.clientSettlementId, s.externalPaymentTxId, s.externalProviderTxId,
                    s.paymentSource, Boolean(s.sandboxMode)
                ]
            );
            return rows[0];
        },

        async confirmPendingPaymentSettlement(client, s) {
            const { rows } = await client.query(
                `UPDATE expense_service.expense_settlements
                 SET status = 'confirmed',
                     confirmed_by = $2,
                     confirmed_at = NOW(),
                     method = $3,
                     external_payment_tx_id = $4,
                     external_provider_tx_id = $5,
                     payment_source = $6,
                     sandbox_mode = $7,
                     version = version + 1,
                     updated_at = NOW()
                 WHERE id = $1 AND status = 'pending'
                 RETURNING ${SETTLEMENT_COLS}, external_payment_tx_id, external_provider_tx_id, payment_source, sandbox_mode`,
                [
                    s.settlementId, s.confirmedBy, s.method,
                    s.externalPaymentTxId, s.externalProviderTxId, s.paymentSource, Boolean(s.sandboxMode)
                ]
            );
            return rows[0] || null;
        },

        async findRefundCompensationByRefundId(client, refundId) {
            const { rows } = await client.query(
                `SELECT id, refund_id, expense_settlement_id, amount_minor, currency
                 FROM expense_service.payment_refund_compensations WHERE refund_id = $1 LIMIT 1`,
                [refundId]
            );
            return rows[0] || null;
        },

        async insertRefundCompensation(client, c) {
            const { rows } = await client.query(
                `INSERT INTO expense_service.payment_refund_compensations (
                    refund_id, payment_transaction_id, group_id, expense_settlement_id,
                    amount_minor, currency, provider, provider_refund_id, reason, sandbox_mode
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                RETURNING id, refund_id, expense_settlement_id, amount_minor, currency`,
                [
                    c.refundId, c.paymentTransactionId, c.groupId, c.expenseSettlementId,
                    c.amountMinor, c.currency, c.provider, c.providerRefundId,
                    c.reason ?? null, Boolean(c.sandboxMode)
                ]
            );
            return rows[0];
        }
    };
}
