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
    stopUserLocationSharing,
    closeLocationClient,
    resolveRetryConfig,
    MAX_RETRY_ATTEMPTS,
    MAX_RETRY_DELAY_MS
} = await import(pathToFileURL(`${SERVICE_DIR}/src/grpc/client/location.client.js`).href);

const VALID_USER_ID = "11111111-1111-4111-8111-111111111111";
const AUTH_SECRET = "c".repeat(64);
const GROUP_TO_AUTH_KEY = "a".repeat(64);
const MEDIA_TO_AUTH_KEY = "b".repeat(64);
const AUTH_TO_GROUP_KEY = "d".repeat(64);

const LOC_PROTO_PATH = path.join(SERVICE_DIR, "src/grpc/client/location.proto");
const pkgDef = protoLoader.loadSync(LOC_PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const locPkg = grpc.loadPackageDefinition(pkgDef).circleup.location.v1;

const TEST_CERT_DIR = process.env.AUTH_TEST_CERT_DIR || path.join(SERVICE_DIR, "certs");
const TEST_CA_PATH = path.join(TEST_CERT_DIR, "circleup-ca.pem");
const SERVER_CERT = fs.readFileSync(path.join(TEST_CERT_DIR, "auth.crt"));
const SERVER_KEY = fs.readFileSync(path.join(TEST_CERT_DIR, "auth-service.key"));

const startMockLocationServer = (handler) =>
    new Promise((resolve, reject) => {
        const srv = new grpc.Server();
        srv.addService(locPkg.LocationService.service, {
            StopUserLocationSharing: handler
        });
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

const snapshotLocEnv = () => ({
    NODE_ENV: process.env.NODE_ENV,
    LOCATION_SERVICE_HOST: process.env.LOCATION_SERVICE_HOST,
    LOCATION_SERVICE_PORT: process.env.LOCATION_SERVICE_PORT,
    LOCATION_SERVICE_CA_PATH: process.env.LOCATION_SERVICE_CA_PATH,
    LOCATION_SERVICE_TLS_SERVER_NAME: process.env.LOCATION_SERVICE_TLS_SERVER_NAME,
    LOCATION_SERVICE_DEADLINE_MS: process.env.LOCATION_SERVICE_DEADLINE_MS,
    AUTH_SERVICE_SECRET: process.env.AUTH_SERVICE_SECRET,
    GROUP_TO_AUTH_GRPC_KEY: process.env.GROUP_TO_AUTH_GRPC_KEY,
    MEDIA_TO_AUTH_GRPC_KEY: process.env.MEDIA_TO_AUTH_GRPC_KEY,
    AUTH_TO_GROUP_GRPC_KEY: process.env.AUTH_TO_GROUP_GRPC_KEY
});

const restoreEnv = (snap) => {
    for (const [k, v] of Object.entries(snap)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    closeLocationClient();
};

test("resolveRetryConfig enforces hard max 3 attempts and bounded retry delay", () => {
    assert.equal(MAX_RETRY_ATTEMPTS, 3);
    assert.equal(MAX_RETRY_DELAY_MS, 1000);

    assert.deepEqual(resolveRetryConfig({ maxAttempts: 10, retryDelayMs: 60000 }), {
        maxAttempts: 3,
        retryDelayMs: 1000
    });
    assert.deepEqual(resolveRetryConfig({ maxAttempts: 0, retryDelayMs: -1 }), {
        maxAttempts: 3,
        retryDelayMs: 150
    });
    assert.deepEqual(resolveRetryConfig({ maxAttempts: 2, retryDelayMs: 0 }), {
        maxAttempts: 2,
        retryDelayMs: 0
    });
});

test("Location client hard-caps attempts at 3, retries only UNAVAILABLE/DEADLINE_EXCEEDED, and skips retry on permanent errors", async () => {
    const snap = snapshotLocEnv();
    let calls = 0;
    let mode = "always_unavailable";

    const { srv, port } = await startMockLocationServer((call, cb) => {
        calls += 1;
        if (mode === "always_unavailable") {
            return cb({ code: grpc.status.UNAVAILABLE, message: "down" });
        }
        if (mode === "flaky_unavailable") {
            if (calls < 3) return cb({ code: grpc.status.UNAVAILABLE, message: "transient" });
            return cb(null, { success: true, message: "stopped", stopped_count: 2 });
        }
        if (mode === "flaky_deadline") {
            if (calls === 1) {
                setTimeout(() => cb(null, { success: true, message: "late", stopped_count: 0 }), 900);
                return;
            }
            return cb(null, { success: true, message: "stopped", stopped_count: 1 });
        }
        if (mode === "unauthenticated") {
            return cb({ code: grpc.status.UNAUTHENTICATED, message: "bad secret" });
        }
        if (mode === "logical_false") {
            return cb(null, { success: false, message: "db update incomplete", stopped_count: 0 });
        }
        cb({ code: grpc.status.INVALID_ARGUMENT, message: "bad request" });
    });

    try {
        process.env.NODE_ENV = "test";
        process.env.LOCATION_SERVICE_HOST = "127.0.0.1";
        process.env.LOCATION_SERVICE_PORT = String(port);
        process.env.LOCATION_SERVICE_CA_PATH = TEST_CA_PATH;
        process.env.LOCATION_SERVICE_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_SERVICE_SECRET = AUTH_SECRET;
        process.env.GROUP_TO_AUTH_GRPC_KEY = GROUP_TO_AUTH_KEY;
        process.env.MEDIA_TO_AUTH_GRPC_KEY = MEDIA_TO_AUTH_KEY;
        process.env.AUTH_TO_GROUP_GRPC_KEY = AUTH_TO_GROUP_KEY;
        closeLocationClient();

        // 1. Caller requesting 10 attempts is capped at 3
        calls = 0;
        mode = "always_unavailable";
        await assert.rejects(
            () => stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION", { maxAttempts: 10, retryDelayMs: 5 }),
            (e) => e.statusCode === 503 && e.code === "LOCATION_UNAVAILABLE"
        );
        assert.equal(calls, 3);

        // 2. Recovers on 3rd attempt for UNAVAILABLE
        calls = 0;
        mode = "flaky_unavailable";
        const ok1 = await stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_SUSPENSION", { maxAttempts: 3, retryDelayMs: 5 });
        assert.equal(ok1.success, true);
        assert.equal(ok1.stopped_count, 2);
        assert.equal(calls, 3);

        // 3. Recovers on 2nd attempt after DEADLINE_EXCEEDED (minimum allowed deadlineMs is 500ms)
        calls = 0;
        mode = "flaky_deadline";
        const ok2 = await stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION", {
            deadlineMs: 500,
            maxAttempts: 3,
            retryDelayMs: 5
        });
        assert.equal(ok2.success, true);
        assert.equal(calls, 2);

        // 4. Permanent / logical errors never retry
        for (const [m, expectedCode] of [
            ["unauthenticated", "LOCATION_AUTH_ERROR"],
            ["invalid_arg", "INVALID_USER_ID"],
            ["logical_false", "LOCATION_CLEANUP_FAILED"]
        ]) {
            calls = 0;
            mode = m;
            await assert.rejects(
                () => stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION", { maxAttempts: 3, retryDelayMs: 5 }),
                (e) => e.code === expectedCode
            );
            assert.equal(calls, 1);
        }
    } finally {
        await shutdownServer(srv);
        restoreEnv(snap);
    }
});

test("Location client verifies TLS CA, rejects corrupted CA PEM, resets cache on config changes, and closes cleanly", async () => {
    const snap = snapshotLocEnv();
    let srv1Calls = 0;
    let srv2Calls = 0;

    const { srv: srv1, port: port1 } = await startMockLocationServer((call, cb) => {
        srv1Calls += 1;
        assert.equal(call.metadata.get("x-service-name")[0], "auth-user-service");
        assert.equal(call.metadata.get("x-service-key")[0], AUTH_SECRET);
        assert.equal(call.request.scope, "ALL_SESSIONS");
        cb(null, { success: true, message: "srv1", stopped_count: 1 });
    });

    const { srv: srv2, port: port2 } = await startMockLocationServer((_call, cb) => {
        srv2Calls += 1;
        cb(null, { success: true, message: "srv2", stopped_count: 0 });
    });

    const badPemPath = path.join(os.tmpdir(), `corrupt-loc-ca-${Date.now()}.pem`);
    const wrongCaPath = path.join(os.tmpdir(), `wrong-loc-ca-${Date.now()}.pem`);
    fs.writeFileSync(badPemPath, "CORRUPT CA DATA");
    fs.writeFileSync(wrongCaPath, rootCertificates[0]);

    try {
        process.env.NODE_ENV = "test";
        process.env.LOCATION_SERVICE_HOST = "127.0.0.1";
        process.env.LOCATION_SERVICE_PORT = String(port1);
        process.env.LOCATION_SERVICE_CA_PATH = TEST_CA_PATH;
        process.env.LOCATION_SERVICE_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_SERVICE_SECRET = AUTH_SECRET;
        delete process.env.GROUP_TO_AUTH_GRPC_KEY;
        delete process.env.MEDIA_TO_AUTH_GRPC_KEY;
        delete process.env.AUTH_TO_GROUP_GRPC_KEY;
        closeLocationClient();

        // 1. Valid CA + reuse
        const r1 = await stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION");
        const r2 = await stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_SUSPENSION");
        assert.equal(r1.message, "srv1");
        assert.equal(r2.message, "srv1");
        assert.equal(srv1Calls, 2);

        // 2. Port change closes old client and dials srv2
        process.env.LOCATION_SERVICE_PORT = String(port2);
        const r3 = await stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION");
        assert.equal(r3.message, "srv2");
        assert.equal(srv2Calls, 1);

        // 3. DNS SAN mismatch rejected
        process.env.LOCATION_SERVICE_TLS_SERVER_NAME = "wrong-location.circleup.local";
        await assert.rejects(
            () => stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION", { maxAttempts: 1 }),
            (e) => e.statusCode === 503 && e.code === "LOCATION_UNAVAILABLE"
        );
        process.env.LOCATION_SERVICE_TLS_SERVER_NAME = "auth-user-service";

        // 4. Wrong CA rejected during TLS handshake
        process.env.LOCATION_SERVICE_CA_PATH = wrongCaPath;
        await assert.rejects(
            () => stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION", { maxAttempts: 1 }),
            (e) => e.statusCode === 503 && e.code === "LOCATION_UNAVAILABLE"
        );

        // 5. Corrupted non-PEM CA throws 500 LOCATION_CONFIG_ERROR and resets cache safely
        process.env.LOCATION_SERVICE_CA_PATH = badPemPath;
        await assert.rejects(
            () => stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION"),
            (e) => e.statusCode === 500 && e.code === "LOCATION_CONFIG_ERROR"
        );

        process.env.LOCATION_SERVICE_CA_PATH = TEST_CA_PATH;
        const r4 = await stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION");
        assert.equal(r4.message, "srv2");
        assert.equal(srv2Calls, 2);

        // 6. Idempotent closeLocationClient
        closeLocationClient();
        closeLocationClient();
        const r5 = await stopUserLocationSharing(VALID_USER_ID, "ACCOUNT_DELETION");
        assert.equal(r5.message, "srv2");
        assert.equal(srv2Calls, 3);
    } finally {
        if (fs.existsSync(badPemPath)) fs.unlinkSync(badPemPath);
        if (fs.existsSync(wrongCaPath)) fs.unlinkSync(wrongCaPath);
        await shutdownServer(srv1);
        await shutdownServer(srv2);
        restoreEnv(snap);
    }
});
