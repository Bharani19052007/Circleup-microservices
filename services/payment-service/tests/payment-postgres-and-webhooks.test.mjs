import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { createApp } from "../src/app.js";
import { createPaymentService } from "../src/services/payment.service.js";
import { createProviders } from "../src/providers/providerFactory.js";
import { createDispatcher } from "../src/services/outboxDispatcher.js";
import { withGroupTransaction } from "../src/config/db.js";

const { Pool } = pg;

function waitForPg(connStr) {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const attempt = async () => {
            const p = new Pool({ connectionString: connStr, ssl: false, connectionTimeoutMillis: 1500 });
            try {
                await p.query("SELECT 1");
                await p.end();
                resolve();
            } catch (e) {
                await p.end().catch(() => {});
                if (Date.now() - start > 30_000) return reject(e);
                setTimeout(attempt, 500);
            }
        };
        attempt();
    });
}

test("Disposable PG17: migrations, forced RLS, immutability, webhooks, concurrency, refunds, recovery, outbox, and lifecycle", async () => {
    const containerName = `cu-pay-test-pg-${crypto.randomBytes(4).toString("hex")}`;
    const adminPw = crypto.randomBytes(12).toString("hex");
    const appPw = crypto.randomBytes(12).toString("hex");
    let port = 0;

    execFileSync("docker", [
        "run", "-d", "--rm", "--name", containerName,
        "-e", `POSTGRES_PASSWORD=${adminPw}`,
        "-p", "127.0.0.1::5432",
        "postgres:17-alpine"
    ], { stdio: "ignore" });

    try {
        const mapped = execFileSync("docker", ["port", containerName, "5432/tcp"], { encoding: "utf8" }).trim();
        port = Number(mapped.split(":").pop());
        const adminUrl = `postgresql://postgres:${adminPw}@127.0.0.1:${port}/postgres`;
        const appUrl = `postgresql://payment_app:${appPw}@127.0.0.1:${port}/postgres`;
        await waitForPg(adminUrl);

        const adminPool = new Pool({ connectionString: adminUrl, ssl: false });
        const appPool = new Pool({ connectionString: appUrl, ssl: false });
        appPool.on("error", () => {});

        const mig001 = fs.readFileSync(path.resolve("migrations/001_create_payment_tables.up.sql"), "utf8");
        const mig002 = fs.readFileSync(path.resolve("migrations/002_payment_rls_and_transactions.up.sql"), "utf8");
        const mig003 = fs.readFileSync(path.resolve("migrations/003_payment_reconciliation_queue.up.sql"), "utf8");
        const down003 = fs.readFileSync(path.resolve("migrations/003_payment_reconciliation_queue.down.sql"), "utf8");
        const down002 = fs.readFileSync(path.resolve("migrations/002_payment_rls_and_transactions.down.sql"), "utf8");
        const down001 = fs.readFileSync(path.resolve("migrations/001_create_payment_tables.down.sql"), "utf8");

        await adminPool.query(mig001);
        await adminPool.query(mig002);
        await adminPool.query(mig003);
        // Idempotent replay
        await adminPool.query(mig001);
        await adminPool.query(mig002);
        await adminPool.query(mig003);
        await adminPool.query(`ALTER ROLE payment_app LOGIN PASSWORD '${appPw}'`);

        // Verify payment_app role flags & forced RLS
        const roleInfo = (await adminPool.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname='payment_app'")).rows[0];
        assert.equal(roleInfo.rolsuper, false);
        assert.equal(roleInfo.rolbypassrls, false);
        const rlsCheck = (await adminPool.query("SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='payment_service' AND c.relkind='r' AND c.relname<>'schema_migrations' AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)")).rows[0].n;
        assert.equal(rlsCheck, 0);

        const g1 = crypto.randomUUID(), g2 = crypto.randomUUID();
        const uA = crypto.randomUUID(), uB = crypto.randomUUID(), uOut = crypto.randomUUID();
        const settlementId = crypto.randomUUID();
        const featureMap = new Map([[g1, true], [g2, false]]);
        const expenseCalls = [];

        const mockGroupClient = {
            checkMembership: async ({ groupId, userId }) => ({ is_member: (groupId === g1 && [uA, uB].includes(userId)) || (groupId === g2 && userId === uA), role: userId === uA ? "OWNER" : "MEMBER" }),
            checkFeatureEnabled: async ({ groupId }) => ({ enabled: Boolean(featureMap.get(groupId)) }),
            checkGroupMemberships: async ({ groupId, memberIds }) => ({ memberships: memberIds.map((id) => ({ user_id: id, is_member: groupId === g1 && [uA, uB].includes(id) })) })
        };
        const mockExpenseClient = {
            getOutstandingBalance: async () => "10000",
            confirmVerifiedPaymentSettlement: async (payload) => { expenseCalls.push(payload); return { confirmed: true }; }
        };
        const webhookSecret = crypto.randomBytes(24).toString("hex");
        const providers = createProviders({ PAYMENT_PROVIDER: "mock_sandbox", PAYMENT_MOCK_WEBHOOK_SECRET: webhookSecret, NODE_ENV: "test" });
        const paymentService = createPaymentService({
            pool: appPool, providers, groupClient: mockGroupClient, expenseClient: mockExpenseClient, allowSandboxSimulation: true
        });
        const mockAuth = (req, res, next) => {
            const h = req.headers.authorization || "";
            if (!h.startsWith("Bearer ")) return res.status(401).json({ success: false, code: "UNAUTHORIZED" });
            req.user = { id: h.slice(7).trim() };
            req.token = req.user.id;
            next();
        };
        const app = createApp({ pool: appPool, paymentService, authenticate: mockAuth, allowedOrigins: ["http://localhost:5173"] });
        const srv = app.listen(0, "127.0.0.1");
        await new Promise((r) => srv.once("listening", r));
        const base = `http://127.0.0.1:${srv.address().port}`;
        const api = (p, { method = "GET", user = uA, body, rawBody, headers = {} } = {}) => fetch(`${base}${p}`, {
            method,
            headers: {
                ...(user ? { Authorization: `Bearer ${user}` } : {}),
                ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
                ...headers
            },
            body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined)
        });

        try {
            // 1. Health, ready, auth, feature gate, non-member, malformed JSON
            assert.equal((await api("/health", { user: null })).status, 200);
            assert.equal((await api("/ready", { user: null })).status, 200);
            assert.equal((await api(`/api/payments/groups/${g1}/requests`, { user: null })).status, 401);
            assert.equal((await api(`/api/payments/groups/${g2}/requests`, { user: uA })).status, 403);
            assert.equal((await api(`/api/payments/groups/${g1}/requests`, { user: uOut })).status, 403);
            assert.equal((await api(`/api/payments/groups/${g1}/requests`, { method: "POST", rawBody: "{bad", headers: { "Content-Type": "application/json" } })).status, 400);

            // 2. Exceeds outstanding balance rejected (409)
            const overRes = await api(`/api/payments/groups/${g1}/requests`, {
                method: "POST", user: uB,
                body: { payerUserId: uB, recipientUserId: uA, amountMinor: "15000", currency: "INR", description: "Too much", idempotencyKey: crypto.randomUUID(), expenseSettlementId: settlementId }
            });
            assert.equal(overRes.status, 409);

            // 3. Create payment request + idempotent replay + incoming/outgoing filters + cancel flow
            const idemCancel = crypto.randomUUID();
            const c1 = await api(`/api/payments/groups/${g1}/requests`, {
                method: "POST", user: uB,
                body: { payerUserId: uB, recipientUserId: uA, amountMinor: "2000", currency: "INR", description: "Cancel me", idempotencyKey: idemCancel, validateOutstanding: false }
            });
            assert.equal(c1.status, 201);
            const cId = (await c1.json()).data.id;
            const cReplay = await api(`/api/payments/groups/${g1}/requests`, {
                method: "POST", user: uB,
                body: { payerUserId: uB, recipientUserId: uA, amountMinor: "2000", currency: "INR", description: "Cancel me", idempotencyKey: idemCancel, validateOutstanding: false }
            });
            assert.equal(cReplay.status, 200);
            assert.equal((await api(`/api/payments/requests/${cId}/cancel`, { method: "POST", user: uB, body: { reason: "changed mind" } })).status, 200);

            const idemMain = crypto.randomUUID();
            const r1 = await api(`/api/payments/groups/${g1}/requests`, {
                method: "POST", user: uB,
                body: { payerUserId: uB, recipientUserId: uA, amountMinor: "10000", currency: "INR", description: "Dinner settlement", idempotencyKey: idemMain, expenseSettlementId: settlementId }
            });
            assert.equal(r1.status, 201);
            const payReq = (await r1.json()).data;

            assert.equal((await (await api(`/api/payments/groups/${g1}/requests?direction=incoming`, { user: uB })).json()).data.items.length, 2);
            assert.equal((await (await api(`/api/payments/groups/${g1}/requests?direction=outgoing`, { user: uA })).json()).data.items.length, 2);

            // Authoritative chat card + cross-group denial
            assert.equal((await api(`/api/payments/groups/${g1}/cards/${payReq.id}`, { user: uA })).status, 200);
            assert.equal((await api(`/api/payments/groups/${g2}/cards/${payReq.id}`, { user: uA })).status, 403);

            // 4. Create checkout attempt (non-payer denied)
            assert.equal((await api(`/api/payments/requests/${payReq.id}/attempts`, { method: "POST", user: uA, body: { clientAttemptId: crypto.randomUUID() } })).status, 403);
            const attRes = await api(`/api/payments/requests/${payReq.id}/attempts`, { method: "POST", user: uB, body: { clientAttemptId: crypto.randomUUID() } });
            assert.equal(attRes.status, 201);
            const attempt = (await attRes.json()).data;

            const mockProvider = providers.getByName("mock_sandbox");
            const sendSigned = (payload) => {
                const s = mockProvider.signWebhookPayload(payload);
                return api("/api/payments/webhooks/mock_sandbox", {
                    method: "POST", user: null, rawBody: s.rawBody,
                    headers: { "Content-Type": "application/json", [s.signatureHeader]: s.signature, "x-circleup-event-id": payload.event_id }
                });
            };

            // 5. Invalid signature rejected (401)
            const badSig = await api("/api/payments/webhooks/mock_sandbox", {
                method: "POST", user: null,
                rawBody: Buffer.from(JSON.stringify({ event_id: "evt_bad", event_type: "payment.captured", data: {} })),
                headers: { "Content-Type": "application/json", "x-circleup-sandbox-signature": "a".repeat(64) }
            });
            assert.equal(badSig.status, 401);

            // 6. Reconciliation mismatch rejected (amount mismatch)
            const mismatch = await (await sendSigned({
                event_id: "evt_mismatch_1", event_type: "payment.captured", occurred_at: new Date().toISOString(),
                data: { provider_order_id: attempt.providerOrderId, provider_transaction_id: "mock_pay_bad", amount_minor: "999", currency: "INR", payer_user_id: uB }
            })).json();
            assert.equal(mismatch.data.status, "rejected");
            assert.equal(mismatch.data.reason, "AMOUNT_MISMATCH");

            // 7. Concurrent duplicate payment.captured webhooks -> strictly ONE tx & ONE Expense sync
            const capEvt = {
                event_id: "evt_cap_1", event_type: "payment.captured", occurred_at: new Date().toISOString(),
                data: { provider_order_id: attempt.providerOrderId, provider_transaction_id: "mock_pay_ok_1", amount_minor: "10000", currency: "INR", payer_user_id: uB }
            };
            const [w1, w2] = await Promise.all([sendSigned(capEvt), sendSigned(capEvt)]);
            assert.equal(w1.status, 200);
            assert.equal(w2.status, 200);
            const txs = (await (await api(`/api/payments/groups/${g1}/transactions`, { user: uA })).json()).data.items;
            assert.equal(txs.length, 1);
            assert.equal(txs[0].settlementSyncStatus, "synced");
            assert.equal(expenseCalls.length, 1);

            // 8. Replayed same event_id with tampered payload -> 409
            const tampered = await sendSigned({ ...capEvt, data: { ...capEvt.data, amount_minor: "5000" } });
            assert.equal(tampered.status, 409);

            // 9. Out-of-order payment.failed AFTER capture -> ignored_stale (never downgrades confirmed!)
            const stale = await (await sendSigned({
                event_id: "evt_stale_fail", event_type: "payment.failed", occurred_at: new Date().toISOString(),
                data: { provider_order_id: attempt.providerOrderId, amount_minor: "10000", currency: "INR", payer_user_id: uB }
            })).json();
            assert.equal(stale.data.status, "ignored_stale");

            // 10. Cannot cancel confirmed request (409)
            assert.equal((await api(`/api/payments/requests/${payReq.id}/cancel`, { method: "POST", user: uA })).status, 409);

            // 11. Immutability & RLS checks directly as payment_app
            assert.equal((await appPool.query("SELECT count(*)::int n FROM payment_service.payment_requests")).rows[0].n, 0);
            await assert.rejects(
                withGroupTransaction(appPool, { groupId: g1, userId: uA }, (c) => c.query("DELETE FROM payment_service.payment_transactions WHERE id = $1", [txs[0].id])),
                (e) => e.code === "42501" || e.code === "55000"
            );
            await assert.rejects(
                adminPool.query("DELETE FROM payment_service.payment_audit_logs"),
                (e) => e.code === "55000"
            );
            await assert.rejects(
                adminPool.query("UPDATE payment_service.payment_transactions SET amount_minor = 1 WHERE id = $1", [txs[0].id]),
                (e) => e.code === "55000"
            );

            // 12. Concurrent refund ceiling test (6000 + 6000 on 10000 -> [201, 409])
            const rfndPay = (amt) => api(`/api/payments/transactions/${txs[0].id}/refunds`, {
                method: "POST", user: uA, body: { amountMinor: String(amt), idempotencyKey: crypto.randomUUID(), reason: "partial" }
            });
            const [rf1, rf2] = await Promise.all([rfndPay(6000), rfndPay(6000)]);
            assert.deepEqual([rf1.status, rf2.status].sort((a, b) => a - b), [201, 409]);
            const remRf = await rfndPay(4000);
            assert.equal(remRf.status, 201);
            const afterFull = (await (await api(`/api/payments/groups/${g1}/transactions`, { user: uA })).json()).data.items[0];
            assert.equal(afterFull.status, "refunded");

            // 13. Account lifecycle monotonic ordering (history untouched)
            const ev1 = crypto.randomUUID();
            assert.deepEqual(await paymentService.handleAccountLifecycleEvent({ event_id: ev1, user_id: uB, status: "SUSPENDED", account_version: "1", occurred_at: new Date().toISOString() }), { accepted: true, duplicate: false, stale: false });
            assert.deepEqual(await paymentService.handleAccountLifecycleEvent({ event_id: ev1, user_id: uB, status: "SUSPENDED", account_version: "1", occurred_at: new Date().toISOString() }), { accepted: true, duplicate: true, stale: false });
            assert.deepEqual(await paymentService.handleAccountLifecycleEvent({ event_id: crypto.randomUUID(), user_id: uB, status: "ACTIVE", account_version: "2", occurred_at: new Date().toISOString() }), { accepted: true, duplicate: false, stale: false });
            assert.deepEqual(await paymentService.handleAccountLifecycleEvent({ event_id: crypto.randomUUID(), user_id: uB, status: "DELETED", account_version: "1", occurred_at: new Date().toISOString() }), { accepted: false, duplicate: false, stale: true });
            assert.equal((await adminPool.query("SELECT count(*)::int n FROM payment_service.payment_transactions")).rows[0].n, 1);

            // 14. Active-client termination recovery (zero unhandled exceptions, listener detached)
            let uncaught = 0;
            const onUncaught = () => { uncaught += 1; };
            process.on("uncaughtException", onUncaught);
            let terminatedClient;
            try {
                await assert.rejects(
                    withGroupTransaction(appPool, { groupId: g1, userId: uA }, async (c) => {
                        terminatedClient = c;
                        const pid = (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
                        await adminPool.query("SELECT pg_terminate_backend($1)", [pid]);
                        await c.query("SELECT 1");
                    }),
                    (e) => e.code === "57P01" || String(e.message).includes("terminated") || String(e.message).includes("not queryable")
                );
                assert.equal(uncaught, 0);
                let c1, c2, c3, l1, l3;
                await withGroupTransaction(appPool, { groupId: g1, userId: uA }, async (c) => { c1 = c; l1 = c.listenerCount("error"); await c.query("SELECT 1"); });
                await withGroupTransaction(appPool, { groupId: g1, userId: uA }, async (c) => { c2 = c; await c.query("SELECT 1"); });
                await withGroupTransaction(appPool, { groupId: g1, userId: uA }, async (c) => { c3 = c; l3 = c.listenerCount("error"); await c.query("SELECT 1"); });
                assert.equal(c1, c3);
                assert.equal(l1, l3);
                assert.ok(c2);
                assert.equal((await appPool.query("SELECT 1 AS ok")).rows[0].ok, 1);
            } finally {
                process.off("uncaughtException", onUncaught);
            }

            // 15. Outbox dispatcher retry -> recovery -> zero duplicates
            let failOnce = true;
            const seen = new Set();
            let attempts = 0;
            const disp = createDispatcher({
                pool: appPool,
                sink: {
                    publish: async (evt) => {
                        attempts += 1;
                        if (failOnce) { failOnce = false; throw new Error("temp"); }
                        seen.add(evt.id);
                    }
                }
            });
            await disp.drain();
            await adminPool.query("UPDATE payment_service.payment_event_outbox SET next_attempt_at = now() WHERE status = 'pending'");
            await disp.drain();
            const remaining = (await adminPool.query("SELECT count(*)::int n FROM payment_service.payment_event_outbox WHERE status <> 'delivered'")).rows[0].n;
            assert.equal(remaining, 0);
            assert.ok(seen.size >= 1 && attempts >= seen.size + 1);
        } finally {
            await new Promise((r) => srv.close(r));
        }

        // 16. Rollback scripts cleanly tear down disposable schema (empty test only check on down003/002/001)
        await adminPool.query("TRUNCATE payment_service.payment_reconciliation_jobs, payment_service.payment_event_outbox, payment_service.payment_audit_logs, payment_service.payment_refunds, payment_service.payment_transactions, payment_service.payment_webhook_events, payment_service.payment_attempts, payment_service.payment_requests");
        await adminPool.query(down003);
        await adminPool.query(down002);
        await adminPool.query(down001);
        await appPool.end().catch(() => {});
        await adminPool.end().catch(() => {});
    } finally {
        try { execFileSync("docker", ["rm", "-f", containerName], { stdio: "ignore" }); } catch {}
    }
});
