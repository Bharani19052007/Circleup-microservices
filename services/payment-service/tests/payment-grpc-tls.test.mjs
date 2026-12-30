import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { startPaymentGrpcServer, validatePaymentGrpcConfig } from "../src/grpc/payment.server.js";

const OPENSSL = process.env.OPENSSL_EXE || (fs.existsSync("C:\\Program Files\\Git\\usr\\bin\\openssl.exe") ? "C:\\Program Files\\Git\\usr\\bin\\openssl.exe" : "openssl");
const hex64 = () => crypto.randomBytes(32).toString("hex");

function generateTempCerts(dir) {
    const caKey = path.join(dir, "ca.key");
    const caCrt = path.join(dir, "ca.crt");
    const srvKey = path.join(dir, "payment.key");
    const srvCsr = path.join(dir, "payment.csr");
    const srvCrt = path.join(dir, "payment.crt");
    const ext = path.join(dir, "ext.cnf");

    execFileSync(OPENSSL, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", caCrt, "-days", "2", "-subj", "/CN=CircleUp Test CA"], { stdio: "ignore" });
    execFileSync(OPENSSL, ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", srvKey, "-out", srvCsr, "-subj", "/CN=payment-service"], { stdio: "ignore" });
    fs.writeFileSync(ext, "subjectAltName=DNS:payment-service\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n");
    execFileSync(OPENSSL, ["x509", "-req", "-in", srvCsr, "-CA", caCrt, "-CAkey", caKey, "-CAcreateserial", "-out", srvCrt, "-days", "2", "-extfile", ext], { stdio: "ignore" });
    return { caCrt, srvKey, srvCrt };
}

test("Payment gRPC TLS server enforces distinct keys, allowlists, metadata hygiene, and hostname verification", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-pay-tls-"));
    try {
        const { caCrt, srvKey, srvCrt } = generateTempCerts(dir);
        const dup = hex64();
        assert.throws(() => validatePaymentGrpcConfig({
            NODE_ENV: "test", GRPC_PORT: "0", GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey,
            AUTH_GRPC_CA_PATH: caCrt, GROUP_GRPC_CA_PATH: caCrt, EXPENSE_GRPC_CA_PATH: caCrt,
            PAYMENT_TO_AUTH_GRPC_KEY: dup, PAYMENT_TO_GROUP_GRPC_KEY: dup, PAYMENT_TO_EXPENSE_GRPC_KEY: hex64(),
            AUTH_TO_PAYMENT_GRPC_KEY: hex64(), GROUP_TO_PAYMENT_GRPC_KEY: hex64()
        }), /Duplicate/);

        const env = {
            NODE_ENV: "test", GRPC_HOST: "127.0.0.1", GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey,
            AUTH_GRPC_CA_PATH: caCrt, GROUP_GRPC_CA_PATH: caCrt, EXPENSE_GRPC_CA_PATH: caCrt,
            PAYMENT_TO_AUTH_GRPC_KEY: hex64(), PAYMENT_TO_GROUP_GRPC_KEY: hex64(), PAYMENT_TO_EXPENSE_GRPC_KEY: hex64(),
            AUTH_TO_PAYMENT_GRPC_KEY: hex64(), GROUP_TO_PAYMENT_GRPC_KEY: hex64()
        };

        const mockSvc = {
            getGroupSummaryForGrpc: async ({ groupId, currency }) => ({ group_id: groupId, currency, pending_request_count: 1, confirmed_transaction_count: 2, confirmed_volume_minor: "5000", refunded_volume_minor: "0" }),
            checkUserHasPendingForGrpc: async () => ({ has_pending: true, pending_requests_count: 1, pending_refunds_count: 0 }),
            handleAccountLifecycleEvent: async () => ({ accepted: true, duplicate: false, stale: false })
        };

        const handle = await startPaymentGrpcServer({ paymentService: mockSvc, env });
        const def = protoLoader.loadSync(path.resolve("src/proto/payment.proto"), { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
        const PaySvc = grpc.loadPackageDefinition(def).circleup.payment.v1.PaymentService;
        const ca = fs.readFileSync(caCrt);

        const client = new PaySvc(`127.0.0.1:${handle.port}`, grpc.credentials.createSsl(ca), { "grpc.ssl_target_name_override": "payment-service" });
        const call = (fn, req, md) => new Promise((res, rej) => client[fn](req, md, (e, r) => (e ? rej(e) : res(r))));
        const mkMd = (name, key) => { const m = new grpc.Metadata(); m.set("x-service-name", name); m.set("x-service-key", key); return m; };

        try {
            const sum = await call("GetGroupPaymentSummary", { group_id: crypto.randomUUID(), currency: "INR" }, mkMd("group-service", env.GROUP_TO_PAYMENT_GRPC_KEY));
            assert.equal(sum.confirmed_volume_minor, "5000");

            const lc = await call("NotifyAccountLifecycle", { event_id: crypto.randomUUID(), user_id: crypto.randomUUID(), status: "SUSPENDED", account_version: "1", occurred_at: new Date().toISOString() }, mkMd("auth-user-service", env.AUTH_TO_PAYMENT_GRPC_KEY));
            assert.equal(lc.accepted, true);

            // Allowlist enforcement: PERMISSION_DENIED
            await assert.rejects(
                call("NotifyAccountLifecycle", { event_id: crypto.randomUUID(), user_id: crypto.randomUUID(), status: "DELETED", account_version: "2", occurred_at: new Date().toISOString() }, mkMd("group-service", env.GROUP_TO_PAYMENT_GRPC_KEY)),
                (err) => err.code === grpc.status.PERMISSION_DENIED
            );
            await assert.rejects(
                call("GetGroupPaymentSummary", { group_id: crypto.randomUUID(), currency: "INR" }, mkMd("auth-user-service", env.AUTH_TO_PAYMENT_GRPC_KEY)),
                (err) => err.code === grpc.status.PERMISSION_DENIED
            );

            // Bad key & duplicate metadata: UNAUTHENTICATED
            await assert.rejects(
                call("GetGroupPaymentSummary", { group_id: crypto.randomUUID(), currency: "INR" }, mkMd("group-service", hex64())),
                (err) => err.code === grpc.status.UNAUTHENTICATED
            );
            const dupMd = mkMd("group-service", env.GROUP_TO_PAYMENT_GRPC_KEY);
            dupMd.add("x-service-key", env.GROUP_TO_PAYMENT_GRPC_KEY);
            await assert.rejects(
                call("GetGroupPaymentSummary", { group_id: crypto.randomUUID(), currency: "INR" }, dupMd),
                (err) => err.code === grpc.status.UNAUTHENTICATED
            );

            // Hostname mismatch rejected by TLS
            const badHost = new PaySvc(`127.0.0.1:${handle.port}`, grpc.credentials.createSsl(ca), { "grpc.ssl_target_name_override": "wrong-host" });
            await assert.rejects(
                new Promise((res, rej) => badHost.GetGroupPaymentSummary({ group_id: crypto.randomUUID(), currency: "INR" }, mkMd("group-service", env.GROUP_TO_PAYMENT_GRPC_KEY), (e, r) => (e ? rej(e) : res(r)))),
                (err) => err.code === grpc.status.UNAVAILABLE
            );
            badHost.close();
        } finally {
            client.close();
            await handle.stop();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
