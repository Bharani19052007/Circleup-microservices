import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createDispatcher } from "../src/services/outboxDispatcher.js";
import pg from "pg";
import { createExpenseService } from "../src/services/expense.service.js";
import { withGroupTransaction } from "../src/config/db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIG_DIR = path.resolve(__dirname, "../migrations");

const U_A = "11111111-1111-4111-8111-111111111111";
const U_B = "22222222-2222-4222-8222-222222222222";
const U_C = "33333333-3333-4333-8333-333333333333";
const G_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const G_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const M_1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

test("Disposable PG17: migrations, split integrity, RLS isolation, immutability, idempotency, concurrency, settlements, lifecycle, and rollback", async () => {
    const container = `cu-p11-exp-pg-${process.pid}`;
    const port = 55440 + (process.pid % 100);
    const adminUrl = `postgresql://postgres:disp_exp_admin@127.0.0.1:${port}/postgres`;
    const appUrl = `postgresql://expense_app:disp_exp_app@127.0.0.1:${port}/postgres`;

    const docker = (...a) => execFileSync("docker", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    let containerId;
    let adminPool = null;
    let appPool = null;

    try {
        containerId = docker("run", "-d", "--rm", "--name", container, "-p", `127.0.0.1:${port}:5432`, "-e", "POSTGRES_PASSWORD=disp_exp_admin", "postgres:17-alpine").trim();
        adminPool = new pg.Pool({ connectionString: adminUrl });
        let ready = false;
        for (let i = 0; i < 40; i += 1) {
            try { await adminPool.query("SELECT 1"); ready = true; break; } catch { await new Promise((r) => setTimeout(r, 350)); }
        }
        assert.equal(ready, true, "disposable PG17 did not become ready");

        // Apply 001 + 002 (and verify re-apply idempotency of 002)
        const m001Up = fs.readFileSync(path.join(MIG_DIR, "001_create_expense_tables.up.sql"), "utf8");
        const m002Up = fs.readFileSync(path.join(MIG_DIR, "002_expense_rls_and_transactions.up.sql"), "utf8");
        await adminPool.query(m001Up);
        await adminPool.query(m002Up);
        await adminPool.query(m002Up);

        const migration = (name) => fs.readFileSync(path.join(MIG_DIR, name), "utf8");
        const up = migration("003_expense_outbox_and_receipt_events.up.sql");
        const down = migration("003_expense_outbox_and_receipt_events.down.sql");
        await adminPool.query(up);
        await adminPool.query(down);
        await adminPool.query(fs.readFileSync(path.join(MIG_DIR, "002_expense_rls_and_transactions.down.sql"), "utf8"));
        await adminPool.query(fs.readFileSync(path.join(MIG_DIR, "001_create_expense_tables.down.sql"), "utf8"));
        const remaining = (await adminPool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'expense_service'")).rows;
        assert.deepEqual(remaining.map((r) => r.table_name), ["schema_migrations"]);
        await adminPool.query(m001Up);
        await adminPool.query(m002Up);
        await adminPool.query(up);
        await adminPool.query(up);
        // Use an independent disposable Auth database with the minimal profiles prerequisite.
        await adminPool.query("CREATE DATABASE auth_fixture");
        const auth = new pg.Client({ connectionString: adminUrl.replace(/postgres$/, "auth_fixture") });
        await auth.connect();
        try {
            await auth.query(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
                CREATE TABLE public.profiles(id uuid primary key, status text, suspended_at timestamptz)`);
            await auth.query(migration("../../auth-user-service/migrations/003_proposed_account_lifecycle_outbox.sql"));
            const authUp = migration("../../auth-user-service/migrations/005_proposed_expense_lifecycle_destination.sql");
            await auth.query(authUp);
            await auth.query(authUp);
            const scalar = async (sql, args) => (await auth.query(sql, args)).rows[0].result;
            assert.equal(await scalar("SELECT enabled AS result FROM account_lifecycle_destinations WHERE destination='expense'"), false);
            await auth.query("UPDATE account_lifecycle_destinations SET enabled=true WHERE destination='expense'");
            await auth.query("SELECT enqueue_account_lifecycle_event($1, 'DELETED')", [U_B]);
            const claim = async () => (await auth.query("SELECT * FROM claim_account_lifecycle_deliveries('expense',1,30)")).rows[0];
            const first = await claim();
            assert.equal(await claim(), undefined);
            const ack = token => scalar("SELECT mark_account_lifecycle_delivery_succeeded($1,'expense',$2) AS result", [first.event_id, token]);
            assert.equal(await ack(null), false);
            assert.equal(await scalar("SELECT mark_account_lifecycle_delivery_failed($1,'expense','TEMP',5,false,$2) AS result",
                [first.event_id, first.lease_token]), true);
            assert.equal(await claim(), undefined);
            await auth.query("UPDATE account_lifecycle_deliveries SET next_retry_at=now() WHERE destination='expense'");
            const second = await claim();
            assert.equal(await ack(first.lease_token), false);
            assert.equal(await ack(second.lease_token), true);
            assert.equal(await claim(), undefined);
        } finally { await auth.end(); }

        // Give least-privilege expense_app a LOGIN password (NOBYPASSRLS preserved!)
        await adminPool.query("ALTER ROLE expense_app WITH LOGIN PASSWORD 'disp_exp_app' NOBYPASSRLS");
        const roleRow = (await adminPool.query("SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'expense_app'")).rows[0];
        assert.equal(roleRow.rolbypassrls, false);
        assert.equal(roleRow.rolsuper, false);

        appPool = new pg.Pool({ connectionString: appUrl, max: 6 });
        const service = createExpenseService({
            pool: appPool,
            checkFeatureEnabled: async (gid, uid, feature) => {
                assert.equal(feature, "EXPENSE_SPLITTING");
                return { enabled: gid !== G_2 };
            },
            checkGroupMemberships: async (gid, actor, ids) => {
                assert.equal(gid, G_1);
                assert.ok([U_A, U_B, U_C].includes(actor));
                return ids.filter(id => [U_A, U_B, U_C].includes(id));
            },
            checkMembership: async (gid, uid) => {
                if (gid === G_1 && [U_A, U_B, U_C].includes(uid)) return { isMember: true, role: uid === U_A ? "OWNER" : "MEMBER" };
                if (gid === G_2 && uid === U_C) return { isMember: true, role: "OWNER" };
                return { isMember: false, role: "" };
            },
            getGroupMedia: async (gid) => gid === G_1 ? [{ media_id: M_1, file_name: "bill.png", mime_type: "image/png", file_size: 4096 }] : []
        });

        await assert.rejects(service.listGroupExpenses({ actorId: U_C, groupId: G_2 }), { code: "FEATURE_DISABLED" });
        await assert.rejects(service.listGroupExpenses({ actorId: U_A, groupId: G_2 }), { code: "FORBIDDEN_GROUP_ACCESS" });
        // 1. Transactional create + equal split + idempotency
        const clientExpenseId = randomUUID();
        const c1 = await service.createExpense({
            actorId: U_A,
            token: "t",
            body: {
                groupId: G_1,
                clientExpenseId,
                paidBy: U_A,
                description: "Dinner",
                category: "food",
                amountMinor: 10000,
                currency: "INR",
                splitMethod: "equal",
                expenseDate: "2026-12-30",
                participants: [{ userId: U_A }, { userId: U_B }, { userId: U_C }]
            }
        });
        assert.equal(c1.created, true);
        assert.equal(c1.expense.participants.reduce((a, p) => a + BigInt(p.shareMinor), 0n), 10000n);

        const ref = { actorId: U_B, kind: "expense", groupId: G_1, entityId: c1.expense.id };
        const card = await service.getCard({ ...ref, title: "forged", amountMinor: "0" });
        assert.equal(card.amountMinor, "10000");
        assert.equal(card.title, "Dinner");
        await assert.rejects(service.getCard({ ...ref, groupId: G_2 }), { code: "FORBIDDEN_GROUP_ACCESS" });
        await assert.rejects(service.getCard({ ...ref, entityId: "bad" }), { code: "INVALID_UUID" });
        await assert.rejects(service.voidExpense({ actorId: U_B, expenseId: c1.expense.id }), { code: "FORBIDDEN" });

        // Idempotent replay -> created: false, same ID
        const cReplay = await service.createExpense({
            actorId: U_A,
            token: "t",
            body: {
                groupId: G_1,
                clientExpenseId,
                paidBy: U_A,
                description: "Dinner",
                category: "food",
                amountMinor: 10000,
                currency: "INR",
                splitMethod: "equal",
                expenseDate: "2026-12-30",
                participants: [{ userId: U_A }, { userId: U_B }, { userId: U_C }]
            }
        });
        assert.equal(cReplay.created, false);
        assert.equal(cReplay.expense.id, c1.expense.id);

        // 2. Non-member participant rejected
        await assert.rejects(() => service.createExpense({
            actorId: U_A,
            token: "t",
            body: {
                groupId: G_1,
                clientExpenseId: randomUUID(),
                paidBy: U_A,
                description: "Bad member",
                category: "other",
                amountMinor: 100,
                currency: "INR",
                splitMethod: "equal",
                expenseDate: "2026-12-30",
                participants: [{ userId: "99999999-9999-4999-8999-999999999999" }]
            }
        }), { code: "INVALID_PARTICIPANT" });

        // 3. Deferred split-total integrity trigger rejects unbalanced active expense at COMMIT
        await assert.rejects(() => withGroupTransaction(appPool, { groupId: G_1, userId: U_A }, async (client) => {
            const ins = await client.query(
                `INSERT INTO expense_service.expenses (group_id, created_by, paid_by, description, category, amount_minor, currency, split_method, expense_date, client_expense_id)
                 VALUES ($1,$2,$2,'Unbalanced','other',5000,'INR','exact','2026-12-30',$3) RETURNING id`,
                [G_1, U_A, randomUUID()]
            );
            await client.query(
                `INSERT INTO expense_service.expense_participants (expense_id, group_id, user_id, share_minor) VALUES ($1,$2,$3,4000)`,
                [ins.rows[0].id, G_1, U_A]
            );
        }), /EXPENSE_SPLIT_MISMATCH/);

        // 4. RLS isolation: unset GUC returns 0 rows; Group 2 sees 0 rows from Group 1
        const unsetRows = (await appPool.query("SELECT id FROM expense_service.expenses")).rows;
        assert.equal(unsetRows.length, 0);
        const g2Rows = await withGroupTransaction(appPool, { groupId: G_2, userId: U_C }, (client) =>
            client.query("SELECT id FROM expense_service.expenses").then((r) => r.rows)
        );
        assert.equal(g2Rows.length, 0);

        // Cross-group composite FK rejects inserting participant with wrong group_id (fresh user avoids 23505 first)
        await assert.rejects(() => adminPool.query(
            `INSERT INTO expense_service.expense_participants (expense_id, group_id, user_id, share_minor) VALUES ($1,$2,$3,10)`,
            [c1.expense.id, G_2, randomUUID()]
        ), { code: "23503" });

        // 5. Immutable audit log blocks UPDATE/DELETE; expense_app has NO DELETE on expenses/settlements/audit/outbox
        await assert.rejects(() => adminPool.query("UPDATE expense_service.expense_audit_logs SET action = 'voided'"), { code: "55000" });
        await assert.rejects(() => adminPool.query("DELETE FROM expense_service.expense_audit_logs"), { code: "55000" });
        await assert.rejects(() => withGroupTransaction(appPool, { groupId: G_1, userId: U_A }, (c) => c.query("DELETE FROM expense_service.expenses")), { code: "42501" });
        await assert.rejects(() => withGroupTransaction(appPool, { groupId: G_1, userId: U_A }, (c) => c.query("DELETE FROM expense_service.expense_settlements")), { code: "42501" });
        await assert.rejects(() => withGroupTransaction(appPool, { groupId: G_1, userId: U_A }, (c) => c.query("DELETE FROM expense_service.expense_event_outbox")), { code: "42501" });

        // 6. Attach receipt (same-group Media verified, wrong-group rejected)
        const rec = await service.attachReceipt({ actorId: U_A, token: "t", expenseId: c1.expense.id, body: { mediaId: M_1 } });
        assert.equal(rec.mediaId, M_1);
        await assert.rejects(service.attachReceipt({ actorId: U_A, expenseId: c1.expense.id,
            body: { mediaId: M_1 } }), { code: "RECEIPT_EXISTS" });
        await assert.rejects(() => service.attachReceipt({ actorId: U_A, token: "t", expenseId: c1.expense.id, body: { mediaId: randomUUID() } }), { code: "RECEIPT_MEDIA_NOT_FOUND" });

        const removal = { actorId: U_A, expenseId: c1.expense.id, receiptId: rec.id };
        await assert.rejects(service.removeReceipt({ ...removal, actorId: U_B }), { code: "FORBIDDEN" });
        await service.removeReceipt(removal);
        await assert.rejects(service.removeReceipt(removal), { code: "RECEIPT_NOT_FOUND" });
        await assert.rejects(service.getExpenseDetails({ ...removal, expectedGroupId: G_2 }), { code: "EXPENSE_NOT_FOUND" });
        // 7. Optimistic concurrency on update
        const upd = await service.updateExpense({
            actorId: U_A,
            token: "t",
            expenseId: c1.expense.id,
            body: { version: 1, description: "Dinner (Updated)", amountMinor: 9000, splitMethod: "equal", participants: [{ userId: U_A }, { userId: U_B }, { userId: U_C }] }
        });
        assert.equal(upd.version, 2);
        await assert.rejects(() => service.updateExpense({
            actorId: U_A,
            token: "t",
            expenseId: c1.expense.id,
            body: { version: 1, description: "Stale edit" }
        }), { code: "VERSION_CONFLICT" });

        // 8. Settlements: partial, concurrent over-settlement blocked, creditor confirm, confirmed immutability
        // Now each of U_B, U_C owes U_A 3000 paise.
        const [sr1, sr2] = await Promise.allSettled([
            service.recordSettlement({ actorId: U_B, token: "t", groupId: G_1, body: { clientSettlementId: randomUUID(), fromUserId: U_B, toUserId: U_A, amountMinor: 2000, currency: "INR", method: "manual" } }),
            service.recordSettlement({ actorId: U_B, token: "t", groupId: G_1, body: { clientSettlementId: randomUUID(), fromUserId: U_B, toUserId: U_A, amountMinor: 2000, currency: "INR", method: "manual" } })
        ]);
        const fulfilled = [sr1, sr2].filter((r) => r.status === "fulfilled");
        const rejected = [sr1, sr2].filter((r) => r.status === "rejected");
        assert.equal(fulfilled.length, 1, "advisory lock must allow only one of two concurrent 2000-paise settlements against 3000 debt");
        assert.equal(rejected[0].reason.code, "EXCESSIVE_SETTLEMENT");

        const sId = fulfilled[0].value.settlement.id;
        // Debtor cannot self-confirm
        await assert.rejects(() => service.confirmSettlement({ actorId: U_B, token: "t", settlementId: sId }), { code: "FORBIDDEN" });
        // Creditor confirms
        const confirmed = await service.confirmSettlement({ actorId: U_A, token: "t", settlementId: sId });
        assert.equal(confirmed.status, "confirmed");
        // Confirmed settlement is immutable (cannot cancel)
        await assert.rejects(() => service.cancelSettlement({ actorId: U_A, token: "t", settlementId: sId }), { code: "SETTLEMENT_IMMUTABLE" });

        // 9. gRPC summary & unsettled check & account lifecycle idempotency/stale ordering (financial rows preserved!)
        const summary = await service.getGroupSummaryForGrpc({ groupId: G_1, currency: "INR" });
        assert.equal(summary.total_spent_minor, "9000");
        assert.equal(summary.confirmed_settlements_minor, "2000");
        const unB = await service.checkUserHasUnsettledBalanceForGrpc({ userId: U_B });
        assert.equal(unB.has_unsettled, true);

        const ev1 = randomUUID();
        const l1 = await service.handleAccountLifecycleEvent({ event_id: ev1, user_id: U_B, status: "DELETED", account_version: 2, occurred_at: "2026-12-30T00:00:00Z" });
        const lDup = await service.handleAccountLifecycleEvent({ event_id: ev1, user_id: U_B, status: "DELETED", account_version: 2, occurred_at: "2026-12-30T00:00:00Z" });
        const lStale = await service.handleAccountLifecycleEvent({ event_id: randomUUID(), user_id: U_B, status: "ACTIVE", account_version: 1, occurred_at: "2026-12-30T00:00:00Z" });
        assert.deepEqual(l1, { accepted: true, duplicate: false, stale: false });
        assert.deepEqual(lDup, { accepted: true, duplicate: true, stale: false });
        assert.deepEqual(lStale, { accepted: true, duplicate: false, stale: true });
        // Financial record preserved after DELETED event!
        const details = await service.getExpenseDetails({ actorId: U_A, token: "t", expenseId: c1.expense.id });
        assert.equal(details.status, "active");
        assert.equal(details.participants.length, 3);
        assert.ok(details.audit.length >= 2);

        // 10. Soft-void preserves expense & audit trail
        const voided = await service.voidExpense({ actorId: U_A, token: "t", expenseId: c1.expense.id, reason: "Duplicate bill" });
        assert.equal(voided.status, "voided");

        assert.deepEqual(details.receipts, []);
        const events = "expense_service.expense_event_outbox";
        const scoped = fn => withGroupTransaction(appPool, { groupId: G_1, userId: U_A }, fn);
        await assert.rejects(scoped(c => c.query(`UPDATE ${events} SET payload='{}'`)), { code: "42501" });
        assert.equal((await scoped(c => c.query(`UPDATE ${events} SET status='delivered'`))).rowCount, 0);
        await assert.rejects(scoped(c => c.query(`UPDATE expense_service.expense_receipts SET file_name='changed'`)), { code: "42501" });
        const types = (await adminPool.query("SELECT event_type FROM " + events)).rows.map(r => r.event_type);
        for (const type of ["expense.created","expense.updated","expense.voided","expense.receipt_attached",
            "expense.receipt_removed","settlement.recorded","settlement.confirmed"]) {
            assert.equal(types.filter(t => t === type).length, 1, type);
        }
        let attempts = 0;
        const sink = { async publish(row) {
            attempts++;
            if (attempts === 1) throw new Error("retry");
            if (attempts === 2) await adminPool.query(`UPDATE ${events} SET lease_token=gen_random_uuid() WHERE id=$1`, [row.id]);
        } };
        const worker = createDispatcher({ pool: appPool, sink });
        await Promise.all([worker.drain(), worker.drain()]);
        assert.equal(attempts, types.length);
        assert.equal((await adminPool.query(`SELECT id FROM ${events} WHERE status='pending' AND next_attempt_at>now()`)).rowCount, 1);
        assert.equal((await adminPool.query(`SELECT id FROM ${events} WHERE status='leased'`)).rowCount, 1);
        await adminPool.query(`UPDATE ${events} SET next_attempt_at=now(),lease_expires_at=now()`);
        assert.equal(await worker.drain(), 2);
        assert.equal(await worker.drain(), 0);
        await assert.rejects(adminPool.query(down), /Receipt history exists/);
        await adminPool.query("ROLLBACK");
    } finally {
        if (appPool) await appPool.end().catch(() => {});
        if (adminPool) await adminPool.end().catch(() => {});
        if (containerId) docker("rm", "-f", containerId);
    }
});
