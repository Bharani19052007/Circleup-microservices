import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
    notifyPaymentAccountLifecycle,
    checkUserHasPendingPayments,
    closePaymentClient
} from "../src/grpc/client/payment.client.js";
import { buildDefaultDestinations } from "../src/services/lifecycleOutbox.js";
import { deleteAccount } from "../src/services/auth.service.js";
import { startPaymentGrpcServer } from "../../payment-service/src/grpc/payment.server.js";

const OPENSSL = process.env.OPENSSL_EXE || (
    fs.existsSync("C:\\Program Files\\Git\\usr\\bin\\openssl.exe")
        ? "C:\\Program Files\\Git\\usr\\bin\\openssl.exe"
        : "openssl"
);
const hex64 = () => crypto.randomBytes(32).toString("hex");

function genTempCerts(dir) {
    const caKey = path.join(dir, "ca.key");
    const caCrt = path.join(dir, "ca.crt");
    const srvKey = path.join(dir, "payment.key");
    const srvCsr = path.join(dir, "payment.csr");
    const srvCrt = path.join(dir, "payment.crt");
    const ext = path.join(dir, "ext.cnf");
    execFileSync(OPENSSL, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", caCrt, "-days", "2", "-subj", "/CN=CircleUp AuthPay Test CA"], { stdio: "ignore" });
    execFileSync(OPENSSL, ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", srvKey, "-out", srvCsr, "-subj", "/CN=payment-service"], { stdio: "ignore" });
    fs.writeFileSync(ext, "subjectAltName=DNS:payment-service\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n");
    execFileSync(OPENSSL, ["x509", "-req", "-in", srvCsr, "-CA", caCrt, "-CAkey", caKey, "-CAcreateserial", "-out", srvCrt, "-days", "2", "-extfile", ext], { stdio: "ignore" });
    return { caCrt, srvKey, srvCrt };
}

test("buildDefaultDestinations gates payment strictly behind AUTH_LIFECYCLE_PAYMENT_ENABLED", () => {
    const off = buildDefaultDestinations({
        AUTH_LIFECYCLE_GROUP_ENABLED: "true",
        AUTH_LIFECYCLE_MESSAGING_ENABLED: "true",
        AUTH_LIFECYCLE_EXPENSE_ENABLED: "true",
        AUTH_LIFECYCLE_PAYMENT_ENABLED: "false"
    }, { group: () => {}, messaging: () => {}, expense: () => {}, payment: () => {} });
    assert.deepEqual(off.map((d) => d.name), ["group", "messaging", "expense"]);

    const on = buildDefaultDestinations({
        AUTH_LIFECYCLE_GROUP_ENABLED: "true",
        AUTH_LIFECYCLE_MESSAGING_ENABLED: "true",
        AUTH_LIFECYCLE_EXPENSE_ENABLED: "true",
        AUTH_LIFECYCLE_PAYMENT_ENABLED: "true"
    }, { group: () => {}, messaging: () => {}, expense: () => {}, payment: () => {} });
    assert.deepEqual(on.map((d) => d.name), ["group", "messaging", "expense", "payment"]);
});

test("Auth Payment gRPC client verifies TLS, key reuse, NotifyAccountLifecycle, and CheckUserHasPendingPayments", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-auth-pay-cli-"));
    const keys = {
        AUTH_TO_PAYMENT_GRPC_KEY: hex64(),
        PAYMENT_TO_AUTH_GRPC_KEY: hex64(),
        AUTH_TO_EXPENSE_GRPC_KEY: hex64(),
        EXPENSE_TO_AUTH_GRPC_KEY: hex64(),
        AUTH_TO_GROUP_GRPC_KEY: hex64(),
        GROUP_TO_AUTH_GRPC_KEY: hex64(),
        MEDIA_TO_AUTH_GRPC_KEY: hex64(),
        MESSAGING_TO_AUTH_GRPC_KEY: hex64(),
        AUTH_TO_MESSAGING_GRPC_KEY: hex64(),
        AUTH_SERVICE_SECRET: hex64()
    };
    const saved = {};
    let handle;
    try {
        const { caCrt, srvKey, srvCrt } = genTempCerts(dir);
        const payEnv = {
            NODE_ENV: "test", GRPC_HOST: "127.0.0.1", GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey,
            AUTH_GRPC_CA_PATH: caCrt, GROUP_GRPC_CA_PATH: caCrt, EXPENSE_GRPC_CA_PATH: caCrt,
            PAYMENT_TO_AUTH_GRPC_KEY: keys.PAYMENT_TO_AUTH_GRPC_KEY,
            PAYMENT_TO_GROUP_GRPC_KEY: hex64(),
            PAYMENT_TO_EXPENSE_GRPC_KEY: hex64(),
            AUTH_TO_PAYMENT_GRPC_KEY: keys.AUTH_TO_PAYMENT_GRPC_KEY,
            GROUP_TO_PAYMENT_GRPC_KEY: hex64()
        };
        const seenEvents = [];
        handle = await startPaymentGrpcServer({
            env: payEnv,
            paymentService: {
                getGroupSummaryForGrpc: async () => ({}),
                checkUserHasPendingForGrpc: async ({ userId }) => ({
                    has_pending: userId.endsWith("1"),
                    pending_requests_count: userId.endsWith("1") ? 2 : 0,
                    pending_refunds_count: 0
                }),
                handleAccountLifecycleEvent: async (req) => {
                    seenEvents.push(req);
                    return { accepted: true, duplicate: seenEvents.length > 1, stale: false };
                }
            }
        });

        const patch = {
            NODE_ENV: "test",
            PAYMENT_SERVICE_HOST: "127.0.0.1",
            PAYMENT_SERVICE_PORT: String(handle.port),
            PAYMENT_SERVICE_CA_PATH: caCrt,
            PAYMENT_SERVICE_TLS_SERVER_NAME: "payment-service",
            ...keys
        };
        for (const [k, v] of Object.entries(patch)) { saved[k] = process.env[k]; process.env[k] = v; }

        const userPending = "00000000-0000-4000-8000-000000000001";
        const userClear = "00000000-0000-4000-8000-000000000002";

        const lc = await notifyPaymentAccountLifecycle({
            event_id: crypto.randomUUID(),
            user_id: userClear,
            status: "SUSPENDED",
            account_version: 1,
            occurred_at: new Date().toISOString()
        }, { maxAttempts: 2, retryDelayMs: 10 });
        assert.equal(lc.accepted, true);
        assert.equal(seenEvents.length, 1);

        const p1 = await checkUserHasPendingPayments(userPending);
        assert.deepEqual(p1, { hasPending: true, pendingRequestsCount: 2, pendingRefundsCount: 0 });
        const p2 = await checkUserHasPendingPayments(userClear);
        assert.deepEqual(p2, { hasPending: false, pendingRequestsCount: 0, pendingRefundsCount: 0 });

        // Key reuse rejected fail-closed
        process.env.AUTH_TO_PAYMENT_GRPC_KEY = keys.AUTH_TO_GROUP_GRPC_KEY;
        await assert.rejects(checkUserHasPendingPayments(userClear), (e) => e.code === "PAYMENT_CONFIG_ERROR");
        process.env.AUTH_TO_PAYMENT_GRPC_KEY = keys.AUTH_TO_PAYMENT_GRPC_KEY;

        // Invalid status rejected before network call
        await assert.rejects(notifyPaymentAccountLifecycle({
            event_id: crypto.randomUUID(), user_id: userClear, status: "UNKNOWN", account_version: 1, occurred_at: new Date().toISOString()
        }), (e) => e.code === "INVALID_LIFECYCLE_STATUS");

        // Hostname mismatch rejected by TLS
        process.env.PAYMENT_SERVICE_TLS_SERVER_NAME = "wrong-host";
        await assert.rejects(checkUserHasPendingPayments(userClear, null, { maxAttempts: 1 }), (e) => e.code === "PAYMENT_UNAVAILABLE");
    } finally {
        closePaymentClient();
        if (handle) await handle.stop();
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("deleteAccount blocks deletion on pending payments and fails closed on Payment outage", async () => {
    const uid = crypto.randomUUID();
    const makeMockDb = () => {
        let deleted = false;
        const db = {
            get deleted() { return deleted; },
            from(table) {
                assert.equal(table, "profiles");
                return {
                    select() {
                        return {
                            eq() {
                                return {
                                    async maybeSingle() {
                                        return deleted ? { data: null, error: null } : { data: { id: uid, role: "user", status: "active" }, error: null };
                                    }
                                };
                            }
                        };
                    }
                };
            },
            auth: {
                admin: {
                    async getUserById() { return { data: { user: { id: uid, banned_until: null } }, error: null }; },
                    async deleteUser() { deleted = true; return { error: null }; }
                }
            }
        };
        return db;
    };

    let stopCalled = 0;
    const db1 = makeMockDb();
    await assert.rejects(
        deleteAccount(uid, {
            dbClient: db1,
            checkPendingPayments: async () => ({ hasPending: true, pendingRequestsCount: 1, pendingRefundsCount: 0 }),
            stopLocationSharing: async () => { stopCalled += 1; return { success: true }; }
        }),
        (e) => e.statusCode === 409 && e.code === "PENDING_PAYMENTS_EXIST"
    );
    assert.equal(stopCalled, 0);
    assert.equal(db1.deleted, false);

    // Outage fails closed
    const db2 = makeMockDb();
    await assert.rejects(
        deleteAccount(uid, {
            dbClient: db2,
            checkPendingPayments: async () => { throw Object.assign(new Error("down"), { statusCode: 503, code: "PAYMENT_UNAVAILABLE" }); },
            stopLocationSharing: async () => { stopCalled += 1; return { success: true }; }
        }),
        (e) => e.code === "PAYMENT_UNAVAILABLE"
    );
    assert.equal(stopCalled, 0);
    assert.equal(db2.deleted, false);

    // Clear proceeds
    const db3 = makeMockDb();
    const ok = await deleteAccount(uid, {
        dbClient: db3,
        checkPendingPayments: async () => ({ hasPending: false, pendingRequestsCount: 0, pendingRefundsCount: 0 }),
        stopLocationSharing: async () => { stopCalled += 1; return { success: true, stopped_count: 0 }; }
    });
    assert.equal(ok.deleted, true);
    assert.equal(stopCalled, 1);
    assert.equal(db3.deleted, true);
});
