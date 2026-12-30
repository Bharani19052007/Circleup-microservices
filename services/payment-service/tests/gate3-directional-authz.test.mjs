import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";

import { createAuthGrpcClient } from "../src/grpc/auth.client.js";
import { createGroupGrpcClient } from "../src/grpc/group.client.js";
import { startPaymentGrpcServer, validatePaymentGrpcConfig } from "../src/grpc/payment.server.js";
import { validateExpenseGrpcConfig } from "../../expense-service/src/grpc/expense.server.js";

// Prevent peer supabase.js modules from throwing at import time when run from payment-service/.
process.env.SUPABASE_URL ||= "http://127.0.0.1:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "gate3-dummy-non-secret-key";
process.env.SUPABASE_PUBLISHABLE_KEY ||= "gate3-dummy-non-secret-key";
process.env.SUPABASE_ANON_KEY ||= "gate3-dummy-non-secret-key";
process.env.AUTH_SUPABASE_URL ||= "http://127.0.0.1:54321";
process.env.AUTH_SUPABASE_PUBLISHABLE_KEY ||= "gate3-dummy-non-secret-key";
process.env.AUTH_SUPABASE_SERVICE_ROLE_KEY ||= "gate3-dummy-non-secret-key";
process.env.SUPABASE_SECRET_KEY ||= "gate3-dummy-non-secret-key";
process.env.MEDIA_SERVICE_GRPC_KEY ||= crypto.randomBytes(32).toString("hex");

const {
    createAuthGrpcServer,
    startGrpcServer: startAuthGrpcServer,
    stopGrpcServer: stopAuthGrpcServer,
    validateGrpcServerConfig: validateAuthGrpcConfig
} = await import("../../auth-user-service/src/grpc/grpc.server.js");
const {
    withGroupServiceAuth,
    withMediaOrMessagingServiceAuth,
    withGroupMediaOrMessagingServiceAuth
} = await import("../../auth-user-service/src/grpc/grpc.auth.js");
const {
    createAuthenticateCall,
    validateGroupAuthConfig
} = await import("../../group-service/src/grpc/grpc.auth.js");

const OPENSSL = process.env.OPENSSL_EXE || (
    fs.existsSync("C:\\Program Files\\Git\\usr\\bin\\openssl.exe")
        ? "C:\\Program Files\\Git\\usr\\bin\\openssl.exe"
        : "openssl"
);
const hex64 = () => crypto.randomBytes(32).toString("hex");

function generateCaAndLeaf(dir, cn) {
    const caKey = path.join(dir, "ca.key");
    const caCrt = path.join(dir, "ca.crt");
    const srvKey = path.join(dir, `${cn}.key`);
    const srvCsr = path.join(dir, `${cn}.csr`);
    const srvCrt = path.join(dir, `${cn}.crt`);
    const ext = path.join(dir, `${cn}.ext`);
    if (!fs.existsSync(caCrt)) {
        execFileSync(OPENSSL, [
            "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", caKey, "-out", caCrt, "-days", "2", "-subj", "/CN=CircleUp Gate3 Test CA"
        ], { stdio: "ignore" });
    }
    execFileSync(OPENSSL, [
        "req", "-newkey", "rsa:2048", "-nodes",
        "-keyout", srvKey, "-out", srvCsr, "-subj", `/CN=${cn}`
    ], { stdio: "ignore" });
    fs.writeFileSync(ext, `basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${cn}\n`);
    execFileSync(OPENSSL, [
        "x509", "-req", "-in", srvCsr, "-CA", caCrt, "-CAkey", caKey,
        "-CAcreateserial", "-out", srvCrt, "-days", "2", "-extfile", ext
    ], { stdio: "ignore" });
    return { caCrt, srvKey, srvCrt };
}

function loadProto(relPath, pkgParts) {
    const def = protoLoader.loadSync(path.resolve(relPath), {
        keepCase: true, longs: String, enums: String, defaults: true, oneofs: true
    });
    let obj = grpc.loadPackageDefinition(def);
    for (const part of pkgParts) obj = obj[part];
    return obj;
}

function mkMd(name, key, token = null) {
    const md = new grpc.Metadata();
    if (name !== null) md.set("x-service-name", name);
    if (key !== null) md.set("x-service-key", key);
    if (token) md.set("authorization", `Bearer ${token}`);
    return md;
}

const callRpc = (client, fn, req, md) => new Promise((resolve, reject) => {
    client[fn](req, md, (err, res) => (err ? reject(err) : resolve(res)));
});

test("Gate 3 directional authz: Payment->Auth CheckUserStatus, allowlist, malformed/reused/missing credentials", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-g3-auth-"));
    const keys = {
        GROUP_TO_AUTH_GRPC_KEY: hex64(),
        MEDIA_TO_AUTH_GRPC_KEY: hex64(),
        MESSAGING_TO_AUTH_GRPC_KEY: hex64(),
        EXPENSE_TO_AUTH_GRPC_KEY: hex64(),
        PAYMENT_TO_AUTH_GRPC_KEY: hex64(),
        AUTH_TO_PAYMENT_GRPC_KEY: hex64(),
        AUTH_TO_EXPENSE_GRPC_KEY: hex64(),
        AUTH_TO_GROUP_GRPC_KEY: hex64(),
        AUTH_TO_MESSAGING_GRPC_KEY: hex64(),
        AUTH_SERVICE_SECRET: hex64()
    };
    const saved = {};
    for (const [k, v] of Object.entries(keys)) { saved[k] = process.env[k]; process.env[k] = v; }

    let server, payAuthClient, rawClient;
    try {
        const { caCrt, srvKey, srvCrt } = generateCaAndLeaf(dir, "auth-user-service");
        const baseEnv = { NODE_ENV: "test", GRPC_PORT: "0", GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey, ...keys };
        // Reused & malformed key checks
        assert.throws(() => validateAuthGrpcConfig({ ...baseEnv, PAYMENT_TO_AUTH_GRPC_KEY: keys.GROUP_TO_AUTH_GRPC_KEY }));
        assert.throws(() => validateAuthGrpcConfig({ ...baseEnv, PAYMENT_TO_AUTH_GRPC_KEY: "not-hex" }));
        assert.throws(() => validateAuthGrpcConfig({ ...baseEnv, AUTH_TO_PAYMENT_GRPC_KEY: keys.PAYMENT_TO_AUTH_GRPC_KEY }));

        const userId = crypto.randomUUID();
        server = createAuthGrpcServer({
            GetUserProfile: withGroupServiceAuth((_c, cb) => cb(null, { id: userId })),
            GetUsersByIds: withGroupServiceAuth((_c, cb) => cb(null, { users: [] })),
            GetUserDetails: withMediaOrMessagingServiceAuth((_c, cb) => cb(null, { id: userId })),
            CheckUserStatus: withGroupMediaOrMessagingServiceAuth((call, cb) => cb(null, { exists: call.request.user_id === userId, active: true }))
        });
        const { port } = await startAuthGrpcServer({
            server,
            env: { ...baseEnv, GRPC_HOST: "127.0.0.1", GRPC_PORT: "0" }
        });

        payAuthClient = createAuthGrpcClient({
            AUTH_GRPC_HOST: "127.0.0.1",
            AUTH_GRPC_PORT: String(port),
            AUTH_GRPC_CA_PATH: caCrt,
            AUTH_GRPC_TLS_SERVER_NAME: "auth-user-service",
            PAYMENT_TO_AUTH_GRPC_KEY: keys.PAYMENT_TO_AUTH_GRPC_KEY
        });
        const status = await payAuthClient.checkUserStatus(userId);
        assert.deepEqual(status, { exists: true, active: true });

        const authProto = loadProto("src/proto/auth.proto", ["circleup", "auth", "v1"]);
        rawClient = new authProto.AuthService(
            `127.0.0.1:${port}`,
            grpc.credentials.createSsl(fs.readFileSync(caCrt)),
            { "grpc.ssl_target_name_override": "auth-user-service" }
        );
        const payMd = mkMd("payment-service", keys.PAYMENT_TO_AUTH_GRPC_KEY);
        for (const deniedRpc of ["GetUserProfile", "GetUsersByIds", "GetUserDetails"]) {
            const payload = deniedRpc === "GetUsersByIds" ? { user_ids: [userId] } : { user_id: userId };
            await assert.rejects(callRpc(rawClient, deniedRpc, payload, payMd), (e) => e.code === grpc.status.PERMISSION_DENIED);
        }
        // Missing, invalid, malformed, duplicate credentials
        await assert.rejects(callRpc(rawClient, "CheckUserStatus", { user_id: userId }, mkMd(null, null)), (e) => e.code === grpc.status.UNAUTHENTICATED);
        await assert.rejects(callRpc(rawClient, "CheckUserStatus", { user_id: userId }, mkMd("payment-service", hex64())), (e) => e.code === grpc.status.UNAUTHENTICATED);
        await assert.rejects(callRpc(rawClient, "CheckUserStatus", { user_id: userId }, mkMd("payment-service", "badkey")), (e) => e.code === grpc.status.UNAUTHENTICATED);
        const dupMd = mkMd("payment-service", keys.PAYMENT_TO_AUTH_GRPC_KEY);
        dupMd.add("x-service-key", keys.PAYMENT_TO_AUTH_GRPC_KEY);
        await assert.rejects(callRpc(rawClient, "CheckUserStatus", { user_id: userId }, dupMd), (e) => e.code === grpc.status.UNAUTHENTICATED);
    } finally {
        rawClient?.close();
        payAuthClient?.close();
        if (server) await stopAuthGrpcServer(server);
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("Gate 3 directional authz: Payment->Group membership & feature validation, allowlist, reused/malformed credentials", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-g3-grp-"));
    const keys = {
        MEDIA_SERVICE_GRPC_KEY: hex64(),
        LOCATION_SERVICE_GRPC_KEY: hex64(),
        AUTH_TO_GROUP_GRPC_KEY: hex64(),
        MESSAGING_TO_GROUP_GRPC_KEY: hex64(),
        EXPENSE_TO_GROUP_GRPC_KEY: hex64(),
        GROUP_TO_EXPENSE_GRPC_KEY: hex64(),
        PAYMENT_TO_GROUP_GRPC_KEY: hex64(),
        GROUP_TO_PAYMENT_GRPC_KEY: hex64()
    };
    const userId = crypto.randomUUID();
    const otherId = crypto.randomUUID();
    const groupId = crypto.randomUUID();

    // Reused & malformed key checks
    assert.throws(() => validateGroupAuthConfig({ ...keys, PAYMENT_TO_GROUP_GRPC_KEY: keys.EXPENSE_TO_GROUP_GRPC_KEY }));
    assert.throws(() => validateGroupAuthConfig({ ...keys, GROUP_TO_PAYMENT_GRPC_KEY: keys.PAYMENT_TO_GROUP_GRPC_KEY }));
    assert.throws(() => validateGroupAuthConfig({ ...keys, PAYMENT_TO_GROUP_GRPC_KEY: "1234" }));

    let server, payGroupClient, rawClient;
    try {
        const { caCrt, srvKey, srvCrt } = generateCaAndLeaf(dir, "group-service");
        const authenticateCall = createAuthenticateCall(
            { NODE_ENV: "test", ...keys },
            { auth: { getUser: async (tok) => (tok === "valid-user-jwt" ? { data: { user: { id: userId } }, error: null } : { data: null, error: { status: 401 } }) } }
        );
        const groupProto = loadProto("src/proto/group.proto", ["circleup", "group", "v1"]);
        const wrap = (requireUser, fn) => async (call, cb) => {
            try {
                const ctx = await authenticateCall(call, requireUser);
                cb(null, fn(call, ctx));
            } catch (e) {
                cb({ code: e.code ?? grpc.status.INTERNAL, details: e.message });
            }
        };
        server = new grpc.Server();
        server.addService(groupProto.GroupService.service, {
            CheckMembership: wrap(true, () => ({ is_member: true, role: "OWNER", membership_id: crypto.randomUUID() })),
            CheckFeatureEnabled: wrap(true, (call) => ({ enabled: call.request.feature === "PAYMENTS" })),
            CheckGroupMemberships: wrap(true, (call) => ({
                results: (call.request.member_ids || []).map((id) => ({ user_id: id, is_member: true, role: "MEMBER" }))
            })),
            GetStorageLimit: wrap(true, () => ({ storage_limit_bytes: "100" })),
            GetGroupRules: wrap(true, () => ({ rules_json: "{}" })),
            NotifyAccountLifecycle: wrap(false, () => ({ accepted: true }))
        });
        const { port } = await new Promise((res, rej) => {
            server.bindAsync(
                "127.0.0.1:0",
                grpc.ServerCredentials.createSsl(null, [{ private_key: fs.readFileSync(srvKey), cert_chain: fs.readFileSync(srvCrt) }], false),
                (err, p) => (err ? rej(err) : res(p))
            );
        }).then((p) => ({ port: p }));

        payGroupClient = createGroupGrpcClient({
            GROUP_GRPC_HOST: "127.0.0.1",
            GROUP_GRPC_PORT: String(port),
            GROUP_GRPC_CA_PATH: caCrt,
            GROUP_GRPC_TLS_SERVER_NAME: "group-service",
            PAYMENT_TO_GROUP_GRPC_KEY: keys.PAYMENT_TO_GROUP_GRPC_KEY
        });

        const mem = await payGroupClient.checkMembership({ groupId, userId, token: "valid-user-jwt" });
        assert.equal(mem.is_member, true);
        assert.equal(mem.role, "OWNER");
        const feat = await payGroupClient.checkFeatureEnabled({ groupId, userId, feature: "PAYMENTS", token: "valid-user-jwt" });
        assert.equal(feat.enabled, true);
        const batch = await payGroupClient.checkGroupMemberships({ groupId, userId, memberIds: [userId, otherId], token: "valid-user-jwt" });
        assert.equal(batch.memberships.length, 2);

        rawClient = new groupProto.GroupService(
            `127.0.0.1:${port}`,
            grpc.credentials.createSsl(fs.readFileSync(caCrt)),
            { "grpc.ssl_target_name_override": "group-service" }
        );
        const payMd = mkMd("payment-service", keys.PAYMENT_TO_GROUP_GRPC_KEY, "valid-user-jwt");
        await assert.rejects(callRpc(rawClient, "GetStorageLimit", { group_id: groupId, user_id: userId }, payMd), (e) => e.code === grpc.status.PERMISSION_DENIED);
        await assert.rejects(callRpc(rawClient, "GetGroupRules", { group_id: groupId, user_id: userId }, payMd), (e) => e.code === grpc.status.PERMISSION_DENIED);
        await assert.rejects(
            callRpc(rawClient, "NotifyAccountLifecycle", { event_id: crypto.randomUUID(), user_id: userId, status: "DELETED", account_version: "1", occurred_at: new Date().toISOString() }, mkMd("payment-service", keys.PAYMENT_TO_GROUP_GRPC_KEY)),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );
        await assert.rejects(callRpc(rawClient, "CheckMembership", { group_id: groupId, user_id: userId }, mkMd("payment-service", hex64(), "valid-user-jwt")), (e) => e.code === grpc.status.UNAUTHENTICATED);
        await assert.rejects(callRpc(rawClient, "CheckMembership", { group_id: groupId, user_id: userId }, mkMd("payment-service", "malformed", "valid-user-jwt")), (e) => e.code === grpc.status.UNAUTHENTICATED);
        await assert.rejects(callRpc(rawClient, "CheckMembership", { group_id: groupId, user_id: userId }, mkMd(null, null, "valid-user-jwt")), (e) => e.code === grpc.status.UNAUTHENTICATED);
        await assert.rejects(callRpc(rawClient, "CheckMembership", { group_id: groupId, user_id: userId }, mkMd("payment-service", keys.PAYMENT_TO_GROUP_GRPC_KEY)), (e) => e.code === grpc.status.UNAUTHENTICATED);
    } finally {
        rawClient?.close();
        payGroupClient?.close();
        if (server) await new Promise((r) => server.tryShutdown(() => r()));
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test("Gate 3 directional authz: Auth->Payment & Group->Payment contracts, Expense key-reuse rejection, and malformed keys", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-g3-pay-"));
    try {
        const { caCrt, srvKey, srvCrt } = generateCaAndLeaf(dir, "payment-service");
        const payEnv = {
            NODE_ENV: "test", GRPC_HOST: "127.0.0.1", GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey,
            AUTH_GRPC_CA_PATH: caCrt, GROUP_GRPC_CA_PATH: caCrt, EXPENSE_GRPC_CA_PATH: caCrt,
            PAYMENT_TO_AUTH_GRPC_KEY: hex64(), PAYMENT_TO_GROUP_GRPC_KEY: hex64(), PAYMENT_TO_EXPENSE_GRPC_KEY: hex64(),
            AUTH_TO_PAYMENT_GRPC_KEY: hex64(), GROUP_TO_PAYMENT_GRPC_KEY: hex64()
        };

        // Reused & malformed checks on Payment and Expense config validators
        assert.throws(() => validatePaymentGrpcConfig({ ...payEnv, AUTH_TO_PAYMENT_GRPC_KEY: payEnv.GROUP_TO_PAYMENT_GRPC_KEY }));
        assert.throws(() => validatePaymentGrpcConfig({ ...payEnv, GROUP_TO_PAYMENT_GRPC_KEY: "short" }));
        const expSharedKey = hex64();
        assert.throws(() => validateExpenseGrpcConfig({
            NODE_ENV: "test", GRPC_PORT: "0", GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey,
            AUTH_TO_EXPENSE_GRPC_KEY: expSharedKey, GROUP_TO_EXPENSE_GRPC_KEY: hex64(), PAYMENT_TO_EXPENSE_GRPC_KEY: expSharedKey
        }));
        assert.throws(() => validateExpenseGrpcConfig({
            NODE_ENV: "test", GRPC_PORT: "0", GRPC_TLS_CERT_PATH: srvCrt, GRPC_TLS_KEY_PATH: srvKey,
            AUTH_TO_EXPENSE_GRPC_KEY: hex64(), GROUP_TO_EXPENSE_GRPC_KEY: hex64(), PAYMENT_TO_EXPENSE_GRPC_KEY: "zzzz"
        }));

        const mockSvc = {
            getGroupSummaryForGrpc: async ({ groupId, currency }) => ({ group_id: groupId, currency, pending_request_count: 1, confirmed_transaction_count: 0, confirmed_volume_minor: "0", refunded_volume_minor: "0" }),
            checkUserHasPendingForGrpc: async () => ({ has_pending: true, pending_requests_count: 1, pending_refunds_count: 0 }),
            handleAccountLifecycleEvent: async () => ({ accepted: true, duplicate: false, stale: false })
        };
        const handle = await startPaymentGrpcServer({ paymentService: mockSvc, env: payEnv });
        const payProto = loadProto("src/proto/payment.proto", ["circleup", "payment", "v1"]);
        const client = new payProto.PaymentService(
            `127.0.0.1:${handle.port}`,
            grpc.credentials.createSsl(fs.readFileSync(caCrt)),
            { "grpc.ssl_target_name_override": "payment-service" }
        );
        try {
            const uid = crypto.randomUUID(), gid = crypto.randomUUID();
            // Auth allowed: NotifyAccountLifecycle + CheckUserHasPendingPayments
            assert.equal((await callRpc(client, "NotifyAccountLifecycle", { event_id: crypto.randomUUID(), user_id: uid, status: "ACTIVE", account_version: "1", occurred_at: new Date().toISOString() }, mkMd("auth-user-service", payEnv.AUTH_TO_PAYMENT_GRPC_KEY))).accepted, true);
            assert.equal((await callRpc(client, "CheckUserHasPendingPayments", { user_id: uid, group_id: "" }, mkMd("auth-user-service", payEnv.AUTH_TO_PAYMENT_GRPC_KEY))).has_pending, true);
            // Group allowed: GetGroupPaymentSummary + CheckUserHasPendingPayments
            assert.equal((await callRpc(client, "GetGroupPaymentSummary", { group_id: gid, currency: "INR" }, mkMd("group-service", payEnv.GROUP_TO_PAYMENT_GRPC_KEY))).pending_request_count, 1);
            assert.equal((await callRpc(client, "CheckUserHasPendingPayments", { user_id: uid, group_id: gid }, mkMd("group-service", payEnv.GROUP_TO_PAYMENT_GRPC_KEY))).has_pending, true);
            // Cross-service denials & unknown callers
            await assert.rejects(callRpc(client, "GetGroupPaymentSummary", { group_id: gid, currency: "INR" }, mkMd("auth-user-service", payEnv.AUTH_TO_PAYMENT_GRPC_KEY)), (e) => e.code === grpc.status.PERMISSION_DENIED);
            await assert.rejects(callRpc(client, "NotifyAccountLifecycle", { event_id: crypto.randomUUID(), user_id: uid, status: "DELETED", account_version: "2", occurred_at: new Date().toISOString() }, mkMd("group-service", payEnv.GROUP_TO_PAYMENT_GRPC_KEY)), (e) => e.code === grpc.status.PERMISSION_DENIED);
            await assert.rejects(callRpc(client, "CheckUserHasPendingPayments", { user_id: uid, group_id: "" }, mkMd("media-service", hex64())), (e) => e.code === grpc.status.UNAUTHENTICATED);
            await assert.rejects(callRpc(client, "CheckUserHasPendingPayments", { user_id: uid, group_id: "" }, mkMd(null, null)), (e) => e.code === grpc.status.UNAUTHENTICATED);
            await assert.rejects(callRpc(client, "CheckUserHasPendingPayments", { user_id: uid, group_id: "" }, mkMd("auth-user-service", "not-64-hex")), (e) => e.code === grpc.status.UNAUTHENTICATED);
        } finally {
            client.close();
            await handle.stop();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
