import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import pg from "pg";
import { createPaymentService } from "../src/services/payment.service.js";
import { createProviders } from "../src/providers/providerFactory.js";
import { createReconciliationWorker } from "../src/services/reconciliationWorker.js";
import { createExpenseGrpcClient } from "../src/grpc/expense.client.js";
import { startExpenseGrpcServer } from "../../expense-service/src/grpc/expense.server.js";
import { createExpenseService } from "../../expense-service/src/services/expense.service.js";
import { withGroupTransaction as withExpenseGroupTx } from "../../expense-service/src/config/db.js";

const { Pool } = pg;
const OPENSSL = process.env.OPENSSL_EXE || (fs.existsSync("C:\\Program Files\\Git\\usr\\bin\\openssl.exe") ? "C:\\Program Files\\Git\\usr\\bin\\openssl.exe" : "openssl");
const hex64 = () => crypto.randomBytes(32).toString("hex");

function waitForPg(connStr) {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const attempt = async () => {
            const p = new Pool({ connectionString: connStr, ssl: false, connectionTimeoutMillis: 1500 });
            try { await p.query("SELECT 1"); await p.end(); resolve(); }
            catch (e) { await p.end().catch(() => {}); if (Date.now() - start > 30_000) return reject(e); setTimeout(attempt, 500); }
        };
        attempt();
    });
}

function genCerts(dir, cn) {
    const caKey = path.join(dir, "ca.key"), caCrt = path.join(dir, "ca.crt");
    const srvKey = path.join(dir, `${cn}.key`), srvCsr = path.join(dir, `${cn}.csr`), srvCrt = path.join(dir, `${cn}.crt`), ext = path.join(dir, `${cn}.ext`);
    execFileSync(OPENSSL, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", caCrt, "-days", "2", "-subj", "/CN=CircleUp P1211 CA"], { stdio: "ignore" });
    execFileSync(OPENSSL, ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", srvKey, "-out", srvCsr, "-subj", `/CN=${cn}`], { stdio: "ignore" });
    fs.writeFileSync(ext, `subjectAltName=DNS:${cn}\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n`);
    execFileSync(OPENSSL, ["x509", "-req", "-in", srvCsr, "-CA", caCrt, "-CAkey", caKey, "-CAcreateserial", "-out", srvCrt, "-days", "2", "-extfile", ext], { stdio: "ignore" });
    return { caCrt, srvKey, srvCrt };
}

test("Phase 12.1.1 E2E: Auth 006, real Payment->Expense TLS gRPC, sandbox isolation, durable crash recovery, refund compensations, and Expense db.js destroy-guard", async () => {
    const containerName = `cu-p1211-pg-${crypto.randomBytes(4).toString("hex")}`;
    const certDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-p1211-tls-"));
    const adminPw = crypto.randomBytes(12).toString("hex");
    const payPw = crypto.randomBytes(12).toString("hex");
    const expPw = crypto.randomBytes(12).toString("hex");

    execFileSync("docker", [
        "run", "-d", "--rm", "--name", containerName,
        "-e", `POSTGRES_PASSWORD=${adminPw}`, "-p", "127.0.0.1::5432", "postgres:17-alpine"
    ], { stdio: "ignore" });

    let adminPool, payPool, expPool, expGrpc, expClient;
    try {
        const mapped = execFileSync("docker", ["port", containerName, "5432/tcp"], { encoding: "utf8" }).trim();
        const port = Number(mapped.split(":").pop());
        const adminUrl = `postgresql://postgres:${adminPw}@127.0.0.1:${port}/postgres`;
        await waitForPg(adminUrl);
        adminPool = new Pool({ connectionString: adminUrl, ssl: false });

        // Stub minimal Supabase roles/profiles for Auth 003/005/006 rehearsal
        await adminPool.query(`
            DO $$ BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
            END $$;
            CREATE TABLE IF NOT EXISTS public.profiles (id uuid PRIMARY KEY, email text, role text DEFAULT 'user', status text DEFAULT 'active', suspended_at timestamptz);
        `);

        // 1. Auth 003 -> 005 -> 006 rehearsal
        const authDir = path.resolve("../auth-user-service/migrations");
        await adminPool.query(fs.readFileSync(path.join(authDir, "003_proposed_account_lifecycle_outbox.sql"), "utf8"));
        await adminPool.query("UPDATE public.account_lifecycle_destinations SET enabled=true WHERE destination IN ('group','messaging')");
        await adminPool.query(fs.readFileSync(path.join(authDir, "005_proposed_expense_lifecycle_destination.sql"), "utf8"));
        await adminPool.query("UPDATE public.account_lifecycle_destinations SET enabled=true WHERE destination='expense'");
        await adminPool.query(fs.readFileSync(path.join(authDir, "006_proposed_payment_lifecycle_destination.sql"), "utf8"));
        await adminPool.query(fs.readFileSync(path.join(authDir, "006_proposed_payment_lifecycle_destination.sql"), "utf8")); // replay safe

        const dests = (await adminPool.query("SELECT destination, enabled FROM public.account_lifecycle_destinations ORDER BY destination")).rows;
        assert.deepEqual(dests, [
            { destination: "expense", enabled: true },
            { destination: "group", enabled: true },
            { destination: "location", enabled: false },
            { destination: "messaging", enabled: true },
            { destination: "payment", enabled: false }
        ]);

        // Test Auth 006 lease fencing on payment destination
        const evId = crypto.randomUUID(), testUid = crypto.randomUUID();
        await adminPool.query("INSERT INTO public.account_lifecycle_outbox (event_id, user_id, account_version, status, occurred_at) VALUES ($1,$2,1,'SUSPENDED',now())", [evId, testUid]);
        await adminPool.query("INSERT INTO public.account_lifecycle_deliveries (event_id, destination) VALUES ($1,'payment')", [evId]);
        const claimed = (await adminPool.query("SELECT * FROM public.claim_account_lifecycle_deliveries('payment', 10, 30)")).rows;
        assert.equal(claimed.length, 1);
        assert.equal((await adminPool.query("SELECT public.mark_account_lifecycle_delivery_succeeded($1,'payment',$2) ok", [evId, crypto.randomUUID()])).rows[0].ok, false);
        assert.equal((await adminPool.query("SELECT public.mark_account_lifecycle_delivery_succeeded($1,'payment',$2) ok", [evId, claimed[0].lease_token])).rows[0].ok, true);

        // 2. Apply Expense 001..005 and Payment 001..003
        const expMigDir = path.resolve("../expense-service/migrations");
        for (const f of ["001_create_expense_tables.up.sql", "002_expense_rls_and_transactions.up.sql", "003_expense_outbox_and_receipt_events.up.sql", "004_proposed_revoke_public_fn_execute.sql", "005_payment_settlement_integration.up.sql"]) {
            await adminPool.query(fs.readFileSync(path.join(expMigDir, f), "utf8"));
        }
        for (const f of ["001_create_payment_tables.up.sql", "002_payment_rls_and_transactions.up.sql", "003_payment_reconciliation_queue.up.sql"]) {
            await adminPool.query(fs.readFileSync(path.resolve("migrations", f), "utf8"));
        }
        await adminPool.query(`ALTER ROLE expense_app LOGIN PASSWORD '${expPw}'`);
        await adminPool.query(`ALTER ROLE payment_app LOGIN PASSWORD '${payPw}'`);

        expPool = new Pool({ connectionString: `postgresql://expense_app:${expPw}@127.0.0.1:${port}/postgres`, ssl: false });
        payPool = new Pool({ connectionString: `postgresql://payment_app:${payPw}@127.0.0.1:${port}/postgres`, ssl: false });
        expPool.on("error", () => {}); payPool.on("error", () => {});

        const gSandbox = crypto.randomUUID(), gOrdinary = crypto.randomUUID();
        const uA = crypto.randomUUID(), uB = crypto.randomUUID();

        // Seed INR 100.00 expense + participant atomically (required by deferred split-sum constraint trigger)
        const expId = crypto.randomUUID();
        const seedClient = await adminPool.connect();
        try {
            await seedClient.query("BEGIN");
            await seedClient.query(
                `INSERT INTO expense_service.expenses (id, group_id, created_by, paid_by, description, category, amount_minor, currency, split_method, expense_date, status, client_expense_id)
                 VALUES ($1,$2,$3,$3,'Sandbox Dinner','food',10000,'INR','exact',CURRENT_DATE,'active',$4)`,
                [expId, gSandbox, uA, crypto.randomUUID()]
            );
            await seedClient.query(
                `INSERT INTO expense_service.expense_participants (expense_id, group_id, user_id, share_minor, is_included) VALUES ($1,$2,$3,10000,TRUE)`,
                [expId, gSandbox, uB]
            );
            await seedClient.query("COMMIT");
        } catch (e) {
            await seedClient.query("ROLLBACK");
            throw e;
        } finally {
            seedClient.release();
        }

        // Start real TLS Expense gRPC server allowing payment-service on gSandbox ONLY
        const { caCrt, srvKey, srvCrt } = genCerts(certDir, "expense-service");
        const payToExpKey = hex64(), authToExpKey = hex64(), grpToExpKey = hex64();
        const expenseService = createExpenseService({
            pool: expPool,
            allowSandboxSettlements: true,
            sandboxAllowedGroupIds: gSandbox
        });
        expGrpc = await startExpenseGrpcServer({
            expenseService,
            env: {
                NODE_ENV: "test", GRPC_HOST: "127.0.0.1", GRPC_PORT: "0",
                GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey,
                AUTH_TO_EXPENSE_GRPC_KEY: authToExpKey,
                GROUP_TO_EXPENSE_GRPC_KEY: grpToExpKey,
                PAYMENT_TO_EXPENSE_GRPC_KEY: payToExpKey
            }
        });
        expClient = createExpenseGrpcClient({
            EXPENSE_GRPC_HOST: "127.0.0.1", EXPENSE_GRPC_PORT: String(expGrpc.port),
            EXPENSE_GRPC_CA_PATH: caCrt, EXPENSE_GRPC_TLS_SERVER_NAME: "expense-service",
            PAYMENT_TO_EXPENSE_GRPC_KEY: payToExpKey
        });

        // 3. Negative gRPC authz checks: group-service cannot call ConfirmVerifiedPaymentSettlement; bad key rejected; ordinary group denied sandbox
        const def = protoLoader.loadSync(path.resolve("src/proto/expense.proto"), { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
        const ExpSvc = grpc.loadPackageDefinition(def).circleup.expense.v1.ExpenseService;
        const rawClient = new ExpSvc(`127.0.0.1:${expGrpc.port}`, grpc.credentials.createSsl(fs.readFileSync(caCrt)), { "grpc.ssl_target_name_override": "expense-service" });
        const mkMd = (n, k) => { const m = new grpc.Metadata(); m.set("x-service-name", n); m.set("x-service-key", k); return m; };
        const baseReq = {
            payment_transaction_id: crypto.randomUUID(), group_id: gSandbox, payer_user_id: uB, recipient_user_id: uA,
            amount_minor: "10000", currency: "INR", provider: "mock_sandbox", provider_transaction_id: "mock_pay_authz", sandbox_mode: true, verification_source: "mock_sandbox"
        };
        await assert.rejects(
            new Promise((r, j) => rawClient.ConfirmVerifiedPaymentSettlement(baseReq, mkMd("group-service", grpToExpKey), (e, v) => e ? j(e) : r(v))),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );
        await assert.rejects(
            new Promise((r, j) => rawClient.ConfirmVerifiedPaymentSettlement(baseReq, mkMd("payment-service", hex64()), (e, v) => e ? j(e) : r(v))),
            (e) => e.code === grpc.status.UNAUTHENTICATED
        );
        await assert.rejects(
            new Promise((r, j) => rawClient.ConfirmVerifiedPaymentSettlement({ ...baseReq, group_id: gOrdinary }, mkMd("payment-service", payToExpKey), (e, v) => e ? j(e) : r(v))),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );
        rawClient.close();

        // 4. Durable crash/outage simulation: capture succeeds while Expense client fails -> job stays pending -> worker recovers over real TLS!
        const failingExpenseClient = {
            getOutstandingBalance: async () => "10000",
            confirmVerifiedPaymentSettlement: async () => { throw Object.assign(new Error("expense down"), { code: "UNAVAILABLE" }); }
        };
        const mockGroupClient = {
            checkMembership: async () => ({ is_member: true, role: "OWNER" }),
            checkFeatureEnabled: async () => ({ enabled: true }),
            checkGroupMemberships: async ({ memberIds }) => ({ memberships: memberIds.map((id) => ({ user_id: id, is_member: true })) })
        };
        const providers = createProviders({ PAYMENT_PROVIDER: "mock_sandbox", PAYMENT_MOCK_WEBHOOK_SECRET: hex64(), NODE_ENV: "test" });
        const paymentService = createPaymentService({ pool: payPool, providers, groupClient: mockGroupClient, expenseClient: failingExpenseClient, allowSandboxSimulation: true });

        const reqRes = await paymentService.createPaymentRequest({
            actorId: uB, token: "t", requestId: crypto.randomUUID(), groupId: gSandbox,
            body: { payerUserId: uB, recipientUserId: uA, amountMinor: "10000", currency: "INR", description: "Pay Dinner", idempotencyKey: crypto.randomUUID(), expenseSettlementId: crypto.randomUUID() }
        });
        const attRes = await paymentService.createAttempt({
            actorId: uB, token: "t", requestId: crypto.randomUUID(), paymentRequestId: reqRes.request.id,
            body: { clientAttemptId: crypto.randomUUID() }
        });
        // Capture while Expense is "down" -> payment MUST stay confirmed with settlement_sync_status='failed' and pending recon job!
        const capRes = await paymentService.simulateSandboxAttempt({ actorId: uB, token: "t", requestId: crypto.randomUUID(), attemptId: attRes.attempt.id, outcome: "captured" });
        assert.equal(capRes.transaction.status, "confirmed");
        assert.equal(capRes.transaction.settlementSyncStatus, "failed");
        const txId = capRes.transaction.id;
        assert.equal((await adminPool.query("SELECT status FROM payment_service.payment_reconciliation_jobs WHERE payment_transaction_id=$1", [txId])).rows[0].status, "pending");

        // Now clear expense_settlement_id on job payload so Expense creates a confirmed sandbox settlement against the seeded INR 100 balance, and run durable worker over real TLS!
        await adminPool.query("UPDATE payment_service.payment_reconciliation_jobs SET expense_settlement_id=NULL, payload=payload-'expenseSettlementId', next_attempt_at=now() WHERE payment_transaction_id=$1", [txId]);
        const worker = createReconciliationWorker({ pool: payPool, expenseClient: expClient });
        const drained = await worker.drain();
        assert.equal(drained, 1);

        const jobAfter = (await adminPool.query("SELECT status FROM payment_service.payment_reconciliation_jobs WHERE payment_transaction_id=$1", [txId])).rows[0];
        const txAfter = (await adminPool.query("SELECT settlement_sync_status FROM payment_service.payment_transactions WHERE id=$1", [txId])).rows[0];
        assert.equal(jobAfter.status, "completed");
        assert.equal(txAfter.settlement_sync_status, "synced");

        const expSettlement = (await adminPool.query("SELECT id, method, payment_source, sandbox_mode, status FROM expense_service.expense_settlements WHERE external_payment_tx_id=$1", [txId])).rows[0];
        assert.equal(expSettlement.method, "sandbox_payment");
        assert.equal(expSettlement.payment_source, "simulated_sandbox");
        assert.equal(expSettlement.sandbox_mode, true);
        assert.equal(expSettlement.status, "confirmed");

        // Duplicate retry idempotency + mismatch rejection + concurrent overpayment protection
        const dup = await expClient.confirmVerifiedPaymentSettlement({
            paymentTransactionId: txId, groupId: gSandbox, payerUserId: uB, recipientUserId: uA,
            amountMinor: "10000", currency: "INR", provider: "mock_sandbox", providerTransactionId: capRes.transaction.providerTransactionId, sandboxMode: true
        });
        assert.equal(dup.duplicate, true);
        assert.equal(dup.settlement_id, expSettlement.id);
        await assert.rejects(
            expClient.confirmVerifiedPaymentSettlement({
                paymentTransactionId: txId, groupId: gSandbox, payerUserId: uB, recipientUserId: uA,
                amountMinor: "999", currency: "INR", provider: "mock_sandbox", providerTransactionId: capRes.transaction.providerTransactionId, sandboxMode: true
            }),
            /failed/i
        );
        await assert.rejects(
            expClient.confirmVerifiedPaymentSettlement({
                paymentTransactionId: crypto.randomUUID(), groupId: gSandbox, payerUserId: uB, recipientUserId: uA,
                amountMinor: "500", currency: "INR", provider: "mock_sandbox", providerTransactionId: "mock_pay_overpay", sandboxMode: true
            })
        );

        // 5. Refund compensation append-only + immutable trigger + replay idempotency
        const rfndId = crypto.randomUUID();
        const c1 = await expClient.recordPaymentRefundCompensation({
            refundId: rfndId, paymentTransactionId: txId, groupId: gSandbox, expenseSettlementId: expSettlement.id,
            amountMinor: "4000", currency: "INR", provider: "mock_sandbox", providerRefundId: "mock_rfnd_comp_1", reason: "partial", sandboxMode: true
        });
        const c2 = await expClient.recordPaymentRefundCompensation({
            refundId: rfndId, paymentTransactionId: txId, groupId: gSandbox, expenseSettlementId: expSettlement.id,
            amountMinor: "4000", currency: "INR", provider: "mock_sandbox", providerRefundId: "mock_rfnd_comp_1", reason: "partial", sandboxMode: true
        });
        assert.equal(c1.duplicate, false);
        assert.equal(c2.duplicate, true);
        assert.equal(c1.compensation_id, c2.compensation_id);
        await assert.rejects(adminPool.query("DELETE FROM expense_service.payment_refund_compensations"), (e) => e.code === "55000");

        // 6. Expense db.js broken-client destroy-guard PG17 verification
        let uncaught = 0;
        const onUncaught = () => { uncaught += 1; };
        process.on("uncaughtException", onUncaught);
        try {
            await assert.rejects(
                withExpenseGroupTx(expPool, { groupId: gSandbox, userId: uA }, async (c) => {
                    const pid = (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
                    await adminPool.query("SELECT pg_terminate_backend($1)", [pid]);
                    await c.query("SELECT 1");
                }),
                (e) => e.code === "57P01" || String(e.message).includes("terminated") || String(e.message).includes("not queryable")
            );
            assert.equal(uncaught, 0);
            let e1, e3, l1, l3;
            await withExpenseGroupTx(expPool, { groupId: gSandbox, userId: uA }, async (c) => { e1 = c; l1 = c.listenerCount("error"); await c.query("SELECT 1"); });
            await withExpenseGroupTx(expPool, { groupId: gSandbox, userId: uA }, async (c) => { await c.query("SELECT 1"); });
            await withExpenseGroupTx(expPool, { groupId: gSandbox, userId: uA }, async (c) => { e3 = c; l3 = c.listenerCount("error"); await c.query("SELECT 1"); });
            assert.equal(e1, e3);
            assert.equal(l1, l3);
        } finally {
            process.off("uncaughtException", onUncaught);
        }
    } finally {
        expClient?.close();
        if (expGrpc) await expGrpc.stop();
        await payPool?.end().catch(() => {});
        await expPool?.end().catch(() => {});
        await adminPool?.end().catch(() => {});
        fs.rmSync(certDir, { recursive: true, force: true });
        try { execFileSync("docker", ["rm", "-f", containerName], { stdio: "ignore" }); } catch {}
    }
});
