import { rootCertificates } from "node:tls";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";

const {
    checkGroupExists,
    checkMembership,
    checkGroupPermission,
    getStorageLimit,
    checkFeatureEnabled,
    getGroupRules,
    closeGroupClient,
    resolveRetryConfig,
    MAX_RETRY_ATTEMPTS,
    MAX_RETRY_DELAY_MS
} = await import(pathToFileURL(`${SERVICE_DIR}/src/grpc/client/group.client.js`).href);

const VALID_GROUP_ID = "11111111-1111-4111-8111-111111111111";
const VALID_USER_ID = "22222222-2222-4222-8222-222222222222";
const AUTH_TO_GROUP_KEY = "e".repeat(64);
const GROUP_TO_AUTH_KEY = "a".repeat(64);
const MEDIA_TO_AUTH_KEY = "b".repeat(64);
const LOCATION_KEY = "c".repeat(64);
const TEST_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0In0.sig";

const GROUP_PROTO_PATH = path.join(SERVICE_DIR, "src/grpc/client/group.proto");
const pkgDef = protoLoader.loadSync(GROUP_PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const GroupService = pkgDef;
const groupPkg = grpc.loadPackageDefinition(GroupService).circleup.group.v1;

const TEST_CERT_DIR = process.env.AUTH_TEST_CERT_DIR || path.join(SERVICE_DIR, "certs");
const TEST_CA_PATH = path.join(TEST_CERT_DIR, "circleup-ca.pem");
const CA_CERT = fs.readFileSync(TEST_CA_PATH);
const SERVER_CERT = fs.readFileSync(path.join(TEST_CERT_DIR, "auth.crt"));
const SERVER_KEY = fs.readFileSync(path.join(TEST_CERT_DIR, "auth-service.key"));

const startMockGroupServer = (handlerMap) =>
    new Promise((resolve, reject) => {
        const srv = new grpc.Server();
        srv.addService(groupPkg.GroupService.service, handlerMap);
        srv.bindAsync(
            "127.0.0.1:0",
            grpc.ServerCredentials.createSsl(
                null,
                [{ private_key: SERVER_KEY, cert_chain: SERVER_CERT }],
                false
            ),
            (err, port) => (err ? reject(err) : resolve({ srv, port }))
        );
    });

const shutdownServer = (srv) =>
    new Promise((resolve) => srv.tryShutdown(() => resolve()));

const snapshotGroupEnv = () => ({
    NODE_ENV: process.env.NODE_ENV,
    GROUP_SERVICE_HOST: process.env.GROUP_SERVICE_HOST,
    GROUP_SERVICE_PORT: process.env.GROUP_SERVICE_PORT,
    GROUP_SERVICE_CA_PATH: process.env.GROUP_SERVICE_CA_PATH,
    GROUP_SERVICE_TLS_SERVER_NAME: process.env.GROUP_SERVICE_TLS_SERVER_NAME,
    GROUP_SERVICE_DEADLINE_MS: process.env.GROUP_SERVICE_DEADLINE_MS,
    AUTH_TO_GROUP_GRPC_KEY: process.env.AUTH_TO_GROUP_GRPC_KEY,
    GROUP_TO_AUTH_GRPC_KEY: process.env.GROUP_TO_AUTH_GRPC_KEY,
    MEDIA_TO_AUTH_GRPC_KEY: process.env.MEDIA_TO_AUTH_GRPC_KEY,
    AUTH_SERVICE_SECRET: process.env.AUTH_SERVICE_SECRET
});

const restoreEnv = (snap) => {
    for (const [k, v] of Object.entries(snap)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    closeGroupClient();
};

test("Group client rejects missing/invalid config, non-hex64 keys, key reuse, and production TLS override", async () => {
    const snap = snapshotGroupEnv();
    try {
        process.env.NODE_ENV = "test";
        process.env.GROUP_SERVICE_HOST = "group-service";
        process.env.GROUP_SERVICE_PORT = "50052";
        process.env.GROUP_SERVICE_CA_PATH = TEST_CA_PATH;
        process.env.GROUP_TO_AUTH_GRPC_KEY = GROUP_TO_AUTH_KEY;
        process.env.MEDIA_TO_AUTH_GRPC_KEY = MEDIA_TO_AUTH_KEY;
        process.env.AUTH_SERVICE_SECRET = LOCATION_KEY;
        process.env.AUTH_TO_GROUP_GRPC_KEY = AUTH_TO_GROUP_KEY;

        // Missing host
        process.env.GROUP_SERVICE_HOST = "";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID),
            (e) => e.statusCode === 500 && e.code === "GROUP_CONFIG_ERROR"
        );
        process.env.GROUP_SERVICE_HOST = "group-service";

        // Invalid port
        process.env.GROUP_SERVICE_PORT = "99999";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID),
            (e) => e.statusCode === 500 && e.code === "GROUP_CONFIG_ERROR"
        );
        process.env.GROUP_SERVICE_PORT = "50052";

        // Missing CA file
        process.env.GROUP_SERVICE_CA_PATH = "/nonexistent/ca.pem";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID),
            (e) => e.statusCode === 500 && e.code === "GROUP_CONFIG_ERROR"
        );
        process.env.GROUP_SERVICE_CA_PATH = TEST_CA_PATH;

        // Production rejects TLS override
        process.env.NODE_ENV = "production";
        process.env.GROUP_SERVICE_TLS_SERVER_NAME = "auth-user-service";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID),
            (e) => e.statusCode === 500 && e.code === "GROUP_CONFIG_ERROR"
        );
        process.env.NODE_ENV = "test";
        delete process.env.GROUP_SERVICE_TLS_SERVER_NAME;

        // Invalid AUTH_TO_GROUP_GRPC_KEY format
        process.env.AUTH_TO_GROUP_GRPC_KEY = "not-hex64";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID),
            (e) => e.statusCode === 500 && e.code === "GROUP_CONFIG_ERROR"
        );

        // Colliding key with GROUP_TO_AUTH_GRPC_KEY / MEDIA_TO_AUTH_GRPC_KEY / AUTH_SERVICE_SECRET
        for (const reused of [GROUP_TO_AUTH_KEY, MEDIA_TO_AUTH_KEY, LOCATION_KEY]) {
            process.env.AUTH_TO_GROUP_GRPC_KEY = reused;
            await assert.rejects(
                () => checkGroupExists(VALID_GROUP_ID),
                (e) => e.statusCode === 500 && e.code === "GROUP_CONFIG_ERROR" && /must be distinct/.test(e.message)
            );
        }
    } finally {
        restoreEnv(snap);
    }
});

test("Group client rejects invalid UUIDs, empty permission/feature, and missing user JWT before dialing", async () => {
    const snap = snapshotGroupEnv();
    try {
        process.env.NODE_ENV = "test";
        process.env.GROUP_SERVICE_HOST = "127.0.0.1";
        process.env.GROUP_SERVICE_PORT = "59998";
        process.env.GROUP_SERVICE_CA_PATH = TEST_CA_PATH;
        process.env.AUTH_TO_GROUP_GRPC_KEY = AUTH_TO_GROUP_KEY;

        await assert.rejects(
            () => checkGroupExists("bad-uuid"),
            (e) => e.statusCode === 400 && e.code === "INVALID_GROUP_ID"
        );
        await assert.rejects(
            () => checkMembership(VALID_GROUP_ID, "bad-user", TEST_JWT),
            (e) => e.statusCode === 400 && e.code === "INVALID_USER_ID"
        );

        for (const callProtected of [
            () => checkMembership(VALID_GROUP_ID, VALID_USER_ID, ""),
            () => checkMembership(VALID_GROUP_ID, VALID_USER_ID, "Bearer   "),
            () => checkGroupPermission(VALID_GROUP_ID, VALID_USER_ID, "MEDIA_VIEW", null),
            () => getStorageLimit(VALID_GROUP_ID, VALID_USER_ID, "   "),
            () => checkFeatureEnabled(VALID_GROUP_ID, VALID_USER_ID, "LIVE_LOCATION", undefined),
            () => getGroupRules(VALID_GROUP_ID, VALID_USER_ID, "")
        ]) {
            await assert.rejects(
                callProtected,
                (e) => e.statusCode === 401 && e.code === "USER_AUTH_REQUIRED"
            );
        }

        await assert.rejects(
            () => checkGroupPermission(VALID_GROUP_ID, VALID_USER_ID, "   ", TEST_JWT),
            (e) => e.statusCode === 400 && e.code === "INVALID_PERMISSION"
        );
        await assert.rejects(
            () => checkFeatureEnabled(VALID_GROUP_ID, VALID_USER_ID, "", TEST_JWT),
            (e) => e.statusCode === 400 && e.code === "INVALID_FEATURE"
        );
    } finally {
        restoreEnv(snap);
    }
});

test("Group client verifies TLS CA, forwards normalized Bearer JWT, and validates all 6 Group RPC contracts", async () => {
    const snap = snapshotGroupEnv();
    const seenCalls = [];

    const checkAuth = (call, requireUser = true) => {
        const svc = call.metadata.get("x-service-name")[0];
        const key = call.metadata.get("x-service-key")[0];
        const auth = call.metadata.get("authorization")[0] || null;
        if (svc !== "auth-user-service" || key !== AUTH_TO_GROUP_KEY) {
            return { ok: false, code: grpc.status.UNAUTHENTICATED };
        }
        if (requireUser && auth !== `Bearer ${TEST_JWT}`) {
            return { ok: false, code: grpc.status.UNAUTHENTICATED };
        }
        return { ok: true, auth };
    };

    const { srv, port } = await startMockGroupServer({
        CheckGroupExists: (call, cb) => {
            const a = checkAuth(call, false);
            if (!a.ok) return cb({ code: a.code, message: "Invalid service credentials" });
            seenCalls.push({ method: "CheckGroupExists", req: call.request, auth: a.auth });
            cb(null, { exists: true });
        },
        CheckMembership: (call, cb) => {
            const a = checkAuth(call, true);
            if (!a.ok) return cb({ code: a.code, message: "Unauthorized" });
            seenCalls.push({ method: "CheckMembership", req: call.request, auth: a.auth });
            cb(null, { is_member: true, role: "MEMBER" });
        },
        CheckGroupPermission: (call, cb) => {
            const a = checkAuth(call, true);
            if (!a.ok) return cb({ code: a.code, message: "Unauthorized" });
            seenCalls.push({ method: "CheckGroupPermission", req: call.request, auth: a.auth });
            cb(null, { allowed: true });
        },
        GetStorageLimit: (call, cb) => {
            const a = checkAuth(call, true);
            if (!a.ok) return cb({ code: a.code, message: "Unauthorized" });
            seenCalls.push({ method: "GetStorageLimit", req: call.request, auth: a.auth });
            cb(null, {
                group_id: call.request.group_id,
                limit_bytes: "104857600",
                used_bytes: "1024",
                available_bytes: "104856576",
                over_limit: false,
                usage_available: true
            });
        },
        CheckFeatureEnabled: (call, cb) => {
            const a = checkAuth(call, true);
            if (!a.ok) return cb({ code: a.code, message: "Unauthorized" });
            seenCalls.push({ method: "CheckFeatureEnabled", req: call.request, auth: a.auth });
            cb(null, { enabled: true });
        },
        GetGroupRules: (call, cb) => {
            const a = checkAuth(call, true);
            if (!a.ok) return cb({ code: a.code, message: "Unauthorized" });
            seenCalls.push({ method: "GetGroupRules", req: call.request, auth: a.auth });
            cb(null, {
                group_id: call.request.group_id,
                max_image_bytes: "5242880",
                limit_bytes: "104857600",
                features: { media_upload: true }
            });
        }
    });

    try {
        process.env.NODE_ENV = "test";
        process.env.GROUP_SERVICE_HOST = "127.0.0.1";
        process.env.GROUP_SERVICE_PORT = String(port);
        process.env.GROUP_SERVICE_CA_PATH = TEST_CA_PATH;
        process.env.GROUP_SERVICE_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_TO_GROUP_GRPC_KEY = AUTH_TO_GROUP_KEY;
        delete process.env.GROUP_TO_AUTH_GRPC_KEY;
        delete process.env.MEDIA_TO_AUTH_GRPC_KEY;
        delete process.env.AUTH_SERVICE_SECRET;
        closeGroupClient();

        // 1. CheckGroupExists (no user JWT)
        const r1 = await checkGroupExists(` ${VALID_GROUP_ID.toUpperCase()} `);
        assert.deepEqual(r1, { exists: true });
        assert.equal(seenCalls.at(-1).auth, null);
        assert.equal(seenCalls.at(-1).req.group_id, VALID_GROUP_ID);

        // 2. CheckMembership (passes raw token)
        const r2 = await checkMembership(VALID_GROUP_ID, VALID_USER_ID, TEST_JWT);
        assert.deepEqual(r2, { is_member: true, role: "MEMBER" });
        assert.equal(seenCalls.at(-1).auth, `Bearer ${TEST_JWT}`);

        // 3. CheckGroupPermission (passes "Bearer <token>" -> normalized, not double-prefixed)
        const r3 = await checkGroupPermission(VALID_GROUP_ID, VALID_USER_ID, "MEDIA_VIEW", `Bearer ${TEST_JWT}`);
        assert.deepEqual(r3, { allowed: true });
        assert.equal(seenCalls.at(-1).auth, `Bearer ${TEST_JWT}`);

        // 4. GetStorageLimit
        const r4 = await getStorageLimit(VALID_GROUP_ID, VALID_USER_ID, TEST_JWT);
        assert.equal(r4.group_id, VALID_GROUP_ID);
        assert.equal(r4.limit_bytes, "104857600");
        assert.equal(r4.usage_available, true);

        // 5. CheckFeatureEnabled
        const r5 = await checkFeatureEnabled(VALID_GROUP_ID, VALID_USER_ID, "MEDIA_UPLOAD", TEST_JWT);
        assert.deepEqual(r5, { enabled: true });

        // 6. GetGroupRules
        const r6 = await getGroupRules(VALID_GROUP_ID, VALID_USER_ID, TEST_JWT);
        assert.equal(r6.group_id, VALID_GROUP_ID);
        assert.equal(r6.features.media_upload, true);

        // Strict SAN mismatch check using DNS hostname (avoids RFC 6066 IP ServerName warning)
        process.env.GROUP_SERVICE_TLS_SERVER_NAME = "wrong-service.circleup.local";
        closeGroupClient();
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID, { maxAttempts: 1 }),
            (e) => e.statusCode === 503 && e.code === "GROUP_UNAVAILABLE"
        );
    } finally {
        await shutdownServer(srv);
        restoreEnv(snap);
    }
});

test("Group client rejects wrong CA, bad service key (no retry), handles deadlines, transient retries, and sanitizes errors", async () => {
    const snap = snapshotGroupEnv();
    let attemptCounter = 0;
    let mode = "bad_key";

    const { srv, port } = await startMockGroupServer({
        CheckGroupExists: (_call, cb) => {
            attemptCounter += 1;
            if (mode === "bad_key") {
                return cb({ code: grpc.status.UNAUTHENTICATED, message: "secret internal auth detail" });
            }
            if (mode === "slow") {
                setTimeout(() => cb(null, { exists: true }), 1200);
                return;
            }
            if (mode === "flaky") {
                if (attemptCounter < 3) {
                    return cb({ code: grpc.status.UNAVAILABLE, message: "transient" });
                }
                return cb(null, { exists: true });
            }
            if (mode === "always_unavailable") {
                return cb({ code: grpc.status.UNAVAILABLE, message: "raw backend failure" });
            }
            if (mode === "unimplemented") {
                return cb({ code: grpc.status.UNIMPLEMENTED, message: "Group rules configuration is not available" });
            }
            cb({ code: grpc.status.INTERNAL, message: "postgres password leak should never surface" });
        }
    });

    // An unrelated public root must reject the local certificate
    const tmpCaPath = path.join(os.tmpdir(), `untrusted-ca-${Date.now()}.pem`);
    fs.writeFileSync(tmpCaPath, rootCertificates[0]);

    try {
        process.env.NODE_ENV = "test";
        process.env.GROUP_SERVICE_HOST = "127.0.0.1";
        process.env.GROUP_SERVICE_PORT = String(port);
        process.env.GROUP_SERVICE_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_TO_GROUP_GRPC_KEY = AUTH_TO_GROUP_KEY;
        delete process.env.GROUP_TO_AUTH_GRPC_KEY;
        delete process.env.MEDIA_TO_AUTH_GRPC_KEY;
        delete process.env.AUTH_SERVICE_SECRET;

        // 1. Untrusted CA rejected
        process.env.GROUP_SERVICE_CA_PATH = tmpCaPath;
        closeGroupClient();
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID, { maxAttempts: 1 }),
            (e) => e.statusCode === 503 && e.code === "GROUP_UNAVAILABLE"
        );

        // Switch to valid CircleUp Root CA
        process.env.GROUP_SERVICE_CA_PATH = TEST_CA_PATH;
        closeGroupClient();

        // 2. Incorrect service key -> 401 GROUP_AUTHENTICATION_FAILED, NOT retried, sanitized
        attemptCounter = 0;
        mode = "bad_key";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID, { maxAttempts: 3, retryDelayMs: 10 }),
            (e) =>
                e.statusCode === 401 &&
                e.code === "GROUP_AUTHENTICATION_FAILED" &&
                !e.message.includes("secret internal")
        );
        assert.equal(attemptCounter, 1);

        // 3. Deadline expiration -> 504 GROUP_TIMEOUT
        attemptCounter = 0;
        mode = "slow";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID, { deadlineMs: 500, maxAttempts: 1 }),
            (e) => e.statusCode === 504 && e.code === "GROUP_TIMEOUT"
        );

        // 4. Transient UNAVAILABLE retries and recovers on 3rd attempt
        attemptCounter = 0;
        mode = "flaky";
        const recovered = await checkGroupExists(VALID_GROUP_ID, { maxAttempts: 3, retryDelayMs: 10 });
        assert.deepEqual(recovered, { exists: true });
        assert.equal(attemptCounter, 3);

        // 5. Hard max 3 attempts even when caller requests more (e.g. maxAttempts: 10)
        attemptCounter = 0;
        mode = "always_unavailable";
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID, { maxAttempts: 10, retryDelayMs: 5 }),
            (e) => e.statusCode === 503 && e.code === "GROUP_UNAVAILABLE" && !e.message.includes("raw backend")
        );
        assert.equal(attemptCounter, 3);

        // 6. Retry config clamps maxAttempts > 3 and retryDelayMs > MAX_RETRY_DELAY_MS
        assert.deepEqual(resolveRetryConfig({ maxAttempts: 10, retryDelayMs: 60000 }), {
            maxAttempts: MAX_RETRY_ATTEMPTS,
            retryDelayMs: MAX_RETRY_DELAY_MS
        });
        assert.deepEqual(resolveRetryConfig({ maxAttempts: 0, retryDelayMs: -5 }), {
            maxAttempts: 3,
            retryDelayMs: 150
        });

        // 7. Non-retryable permanent errors (PERMISSION_DENIED, INVALID_ARGUMENT, NOT_FOUND, UNIMPLEMENTED, INTERNAL) never retry
        for (const [m, expectedStatus] of [
            ["unimplemented", 501],
            ["internal", 502]
        ]) {
            attemptCounter = 0;
            mode = m;
            await assert.rejects(
                () => checkGroupExists(VALID_GROUP_ID, { maxAttempts: 3, retryDelayMs: 5 }),
                (e) =>
                    e.statusCode === expectedStatus &&
                    !e.message.includes("postgres") &&
                    !e.message.includes("password")
            );
            assert.equal(attemptCounter, 1);
        }
    } finally {
        if (fs.existsSync(tmpCaPath)) fs.unlinkSync(tmpCaPath);
        await shutdownServer(srv);
        restoreEnv(snap);
    }
});

test("Group client retries on DEADLINE_EXCEEDED, rejects corrupted CA PEM, and manages cached lifecycle cleanly", async () => {
    const snap = snapshotGroupEnv();
    let srv1Calls = 0;
    let srv2Calls = 0;

    const { srv: srv1, port: port1 } = await startMockGroupServer({
        CheckGroupExists: (_call, cb) => {
            srv1Calls += 1;
            if (srv1Calls === 1) {
                // First attempt exceeds 500ms deadline; second attempt succeeds
                setTimeout(() => cb(null, { exists: true }), 800);
                return;
            }
            cb(null, { exists: true });
        }
    });

    const { srv: srv2, port: port2 } = await startMockGroupServer({
        CheckGroupExists: (_call, cb) => {
            srv2Calls += 1;
            cb(null, { exists: false });
        }
    });

    const badPemPath = path.join(os.tmpdir(), `corrupt-ca-${Date.now()}.pem`);
    fs.writeFileSync(badPemPath, "NOT A VALID PEM CERT");

    try {
        process.env.NODE_ENV = "test";
        process.env.GROUP_SERVICE_HOST = "127.0.0.1";
        process.env.GROUP_SERVICE_PORT = String(port1);
        process.env.GROUP_SERVICE_CA_PATH = TEST_CA_PATH;
        process.env.GROUP_SERVICE_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_TO_GROUP_GRPC_KEY = AUTH_TO_GROUP_KEY;
        delete process.env.GROUP_TO_AUTH_GRPC_KEY;
        delete process.env.MEDIA_TO_AUTH_GRPC_KEY;
        delete process.env.AUTH_SERVICE_SECRET;
        closeGroupClient();

        // 1. DEADLINE_EXCEEDED retries and recovers on attempt 2
        const res1 = await checkGroupExists(VALID_GROUP_ID, { deadlineMs: 500, maxAttempts: 3, retryDelayMs: 10 });
        assert.deepEqual(res1, { exists: true });
        assert.equal(srv1Calls, 2);

        // 2. Reuses cached client when config unchanged
        const resReuse = await checkGroupExists(VALID_GROUP_ID);
        assert.deepEqual(resReuse, { exists: true });
        assert.equal(srv1Calls, 3);

        // 3. Config change closes old client and switches to srv2 automatically
        process.env.GROUP_SERVICE_PORT = String(port2);
        const res2 = await checkGroupExists(VALID_GROUP_ID);
        assert.deepEqual(res2, { exists: false });
        assert.equal(srv2Calls, 1);

        // 4. Corrupted CA PEM throws GROUP_CONFIG_ERROR and resets cache cleanly so reverting works
        process.env.GROUP_SERVICE_CA_PATH = badPemPath;
        await assert.rejects(
            () => checkGroupExists(VALID_GROUP_ID),
            (e) => e.statusCode === 500 && e.code === "GROUP_CONFIG_ERROR"
        );
        process.env.GROUP_SERVICE_CA_PATH = TEST_CA_PATH;
        const resRecovered = await checkGroupExists(VALID_GROUP_ID);
        assert.deepEqual(resRecovered, { exists: false });
        assert.equal(srv2Calls, 2);

        // 5. closeGroupClient resets cleanly and is idempotent
        closeGroupClient();
        closeGroupClient();
        const resAfterClose = await checkGroupExists(VALID_GROUP_ID);
        assert.deepEqual(resAfterClose, { exists: false });
        assert.equal(srv2Calls, 3);
    } finally {
        if (fs.existsSync(badPemPath)) fs.unlinkSync(badPemPath);
        await shutdownServer(srv1);
        await shutdownServer(srv2);
        restoreEnv(snap);
    }
});
