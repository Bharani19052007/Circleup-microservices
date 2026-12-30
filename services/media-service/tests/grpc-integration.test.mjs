import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.NODE_ENV = "test";
process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SECRET_KEY ||= "sb_secret_test_placeholder";

const KEYS = {
    EXPENSE_TO_MEDIA_GRPC_KEY: "e".repeat(64),
    GROUP_TO_MEDIA_GRPC_KEY: "a".repeat(64),
    GATEWAY_TO_MEDIA_GRPC_KEY: "b".repeat(64),
    MEDIA_SERVICE_GRPC_KEY: "c".repeat(64),
    MEDIA_TO_AUTH_GRPC_KEY: "d".repeat(64)
};

Object.assign(process.env, KEYS);

const {
    mediaProto,
    createMediaGrpcServer,
    validateMediaGrpcConfig,
    startMediaGrpcServer,
    stopMediaGrpcServer
} = await import(`../src/grpc/mediaServer.js`);
const groupClient = await import(`../src/grpc/groupClient.js`);
const groupService = await import(`../src/services/groupService.js`);
const authClient = await import(`../src/grpc/authClient.js`);
const { loadProtoFile } = await import(`../src/utils/grpcUtils.js`);

const VALID_GROUP_ID = "11111111-1111-4111-8111-111111111111";
const VALID_USER_ID = "22222222-2222-4222-8222-222222222222";
const VALID_MEDIA_ID = "33333333-3333-4333-8333-333333333333";
const TEST_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0In0.sig";

let tmpDir;
let caCertPath;
let wrongCaPath;
let mediaCertPath;
let mediaKeyPath;
let groupCertPath;
let groupKeyPath;
let authCertPath;
let authKeyPath;

function generateCert(dir, name, dnsName, caCert, caKey) {
    const keyPath = path.join(dir, `${name}.key`);
    const csrPath = path.join(dir, `${name}.csr`);
    const crtPath = path.join(dir, `${name}.crt`);
    const extPath = path.join(dir, `${name}.ext`);
    fs.writeFileSync(extPath, `subjectAltName=DNS:${dnsName}\n`);
    execFileSync("openssl", [
        "req", "-new", "-newkey", "rsa:2048", "-nodes",
        "-keyout", keyPath, "-out", csrPath, "-subj", `/CN=${dnsName}`
    ], { stdio: "ignore" });
    execFileSync("openssl", [
        "x509", "-req", "-in", csrPath, "-CA", caCert, "-CAkey", caKey,
        "-CAcreateserial", "-out", crtPath, "-days", "2", "-extfile", extPath
    ], { stdio: "ignore" });
    return { keyPath, crtPath };
}

before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "circleup-media-test-"));
    caCertPath = path.join(tmpDir, "ca.pem");
    const caKeyPath = path.join(tmpDir, "ca.key");
    execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", caKeyPath, "-out", caCertPath, "-days", "2",
        "-subj", "/CN=CircleUp-Test-CA"
    ], { stdio: "ignore" });

    wrongCaPath = path.join(tmpDir, "wrong-ca.pem");
    const wrongCaKey = path.join(tmpDir, "wrong-ca.key");
    execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", wrongCaKey, "-out", wrongCaPath, "-days", "2",
        "-subj", "/CN=Wrong-CA"
    ], { stdio: "ignore" });

    ({ crtPath: mediaCertPath, keyPath: mediaKeyPath } = generateCert(tmpDir, "media", "media-service", caCertPath, caKeyPath));
    ({ crtPath: groupCertPath, keyPath: groupKeyPath } = generateCert(tmpDir, "group", "group-service", caCertPath, caKeyPath));
    ({ crtPath: authCertPath, keyPath: authKeyPath } = generateCert(tmpDir, "auth", "auth-user-service", caCertPath, caKeyPath));
});

after(() => {
    groupClient.closeGroupClient();
    authClient.closeAuthClient();
    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Media gRPC server enforces mandatory TLS, key validation, and fail-closed startup", () => {
    assert.throws(
        () => validateMediaGrpcConfig({ GRPC_TLS_ENABLED: "false", ...KEYS }),
        /requires TLS/
    );
    assert.throws(
        () => validateMediaGrpcConfig({ GRPC_PORT: "50054", GRPC_TLS_CERT_PATH: mediaCertPath, GRPC_TLS_KEY_PATH: mediaKeyPath }),
        /GROUP_TO_MEDIA_GRPC_KEY/
    );
    assert.throws(
        () => validateMediaGrpcConfig({
            ...KEYS,
            GRPC_TLS_CERT_PATH: "/nonexistent/media.crt",
            GRPC_TLS_KEY_PATH: mediaKeyPath
        }),
        /certificate not found/
    );
});

test("Media gRPC server authenticates services over TLS, validates UUIDs, sanitizes errors, and shuts down gracefully", async () => {
    const server = createMediaGrpcServer({
        env: KEYS,
        deps: {
            getGroupStorageUsage: async (groupId) => ({
                groupId,
                totalBytes: 2048,
                totalKB: 2,
                totalMB: 0
            }),
            getGroupMediaCount: async () => 3,
            getMemberStorageUsage: async (groupId, userId) => ({
                groupId,
                userId,
                totalBytes: 512
            }),
            getGroupMedia: async () => {
                throw new Error("SELECT secret_internal_column failed on supabase");
            },
            deleteGroupMedia: async () => ({ success: true, deletedCount: 3 }),
            getGroupProfileMedia: async () => null,
            updateGroupProfileMedia: async () => {
                throw new Error("Media not found in this group");
            },
            deleteGroupProfileMedia: async () => ({ success: true, message: "deleted" })
        }
    });

    const { port } = await startMediaGrpcServer({
        server,
        env: {
            ...KEYS,
            GRPC_HOST: "127.0.0.1",
            GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: mediaCertPath,
            GRPC_TLS_KEY_PATH: mediaKeyPath
        }
    });

    const client = new mediaProto.MediaService(
        `127.0.0.1:${port}`,
        grpc.credentials.createSsl(fs.readFileSync(caCertPath)),
        {
            "grpc.ssl_target_name_override": "media-service",
            "grpc.default_authority": "media-service"
        }
    );

    const callRpc = (method, req, meta) =>
        new Promise((resolve) => {
            client[method](req, meta, (err, res) => resolve({ err, res }));
        });

    try {
        // 1. Unauthenticated fails
        const noAuth = await callRpc("GetGroupMediaCount", { group_id: VALID_GROUP_ID }, new grpc.Metadata());
        assert.equal(noAuth.err?.code, grpc.status.UNAUTHENTICATED);

        const expense = new grpc.Metadata();
        expense.set("x-service-name", "expense-service");
        expense.set("x-service-key", KEYS.EXPENSE_TO_MEDIA_GRPC_KEY);
        const list = await callRpc("GetGroupMedia", { group_id: VALID_GROUP_ID }, expense);
        assert.equal(list.err?.details, "Media operation failed"); // authorized, fixture throws
        const denied = await callRpc("DeleteGroupMedia", { group_id: VALID_GROUP_ID }, expense);
        assert.equal(denied.err?.code, grpc.status.PERMISSION_DENIED);

        // 2. api-gateway allowed on read RPC, blocked on delete RPC
        const gwMeta = new grpc.Metadata();
        gwMeta.set("x-service-name", "api-gateway");
        gwMeta.set("x-service-key", KEYS.GATEWAY_TO_MEDIA_GRPC_KEY);
        const gwRead = await callRpc("GetGroupMediaCount", { group_id: VALID_GROUP_ID }, gwMeta);
        assert.equal(gwRead.err, null);
        assert.equal(gwRead.res.count, 3);

        const gwWriteDenied = await callRpc("DeleteGroupMedia", { group_id: VALID_GROUP_ID }, gwMeta);
        assert.equal(gwWriteDenied.err?.code, grpc.status.PERMISSION_DENIED);

        // 3. group-service works across read/write, UUID validation works
        const groupMeta = new grpc.Metadata();
        groupMeta.set("x-service-name", "group-service");
        groupMeta.set("x-service-key", KEYS.GROUP_TO_MEDIA_GRPC_KEY);
        groupMeta.set("x-request-id", "media-req-1");

        const summary = await callRpc("GetGroupMediaSummary", { group_id: VALID_GROUP_ID }, groupMeta);
        assert.equal(summary.err, null);
        assert.equal(summary.res.media_count, 3);
        assert.equal(summary.res.total_bytes, "2048");

        const badUuid = await callRpc("GetGroupMediaCount", { group_id: "invalid" }, groupMeta);
        assert.equal(badUuid.err?.code, grpc.status.INVALID_ARGUMENT);

        // 4. Unexpected DB error is sanitized
        const sanitized = await callRpc("GetGroupMedia", { group_id: VALID_GROUP_ID }, groupMeta);
        assert.equal(sanitized.err?.code, grpc.status.INTERNAL);
        assert.equal(sanitized.err?.details, "Media operation failed");
        assert.ok(!sanitized.err?.details.includes("secret_internal_column"));

        // 5. Missing media maps to NOT_FOUND
        const notFound = await callRpc("UpdateGroupProfileMedia", {
            group_id: VALID_GROUP_ID,
            media_id: VALID_MEDIA_ID
        }, groupMeta);
        assert.equal(notFound.err?.code, grpc.status.NOT_FOUND);
    } finally {
        client.close();
        await stopMediaGrpcServer(server);
    }
});

test("Media outgoing groupClient & authClient verify TLS CA, canonical contracts, JWT forwarding, and retries", async () => {
    const groupObj = loadProtoFile(path.join(SERVICE_DIR, "src/proto/group.proto"));
    const authObj = loadProtoFile(path.join(SERVICE_DIR, "src/proto/auth.proto"));

    const startMock = (svc, impl, cert, key) =>
        new Promise((resolve, reject) => {
            const srv = new grpc.Server();
            srv.addService(svc, impl);
            srv.bindAsync(
                "127.0.0.1:0",
                grpc.ServerCredentials.createSsl(null, [{ private_key: key, cert_chain: cert }], false),
                (err, port) => (err ? reject(err) : resolve({ srv, port }))
            );
        });

    let groupRetryCount = 0;
    const mockGroup = await startMock(
        groupObj.circleup.group.v1.GroupService.service,
        {
            CheckGroupExists: (_c, cb) => cb(null, { exists: true }),
            CheckMembership: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "media-service");
                assert.equal(call.metadata.get("x-service-key")[0], KEYS.MEDIA_SERVICE_GRPC_KEY);
                assert.equal(call.metadata.get("authorization")[0], `Bearer ${TEST_JWT}`);
                cb(null, { is_member: true, role: "MEMBER" });
            },
            CheckGroupPermission: (_c, cb) => cb(null, { allowed: true }),
            GetStorageLimit: (_c, cb) => {
                groupRetryCount += 1;
                if (groupRetryCount === 1) {
                    return cb({ code: grpc.status.UNAVAILABLE, message: "transient" });
                }
                return cb(null, {
                    group_id: VALID_GROUP_ID,
                    limit_bytes: "104857600",
                    used_bytes: "1024",
                    available_bytes: "104856576",
                    over_limit: false,
                    usage_available: true
                });
            },
            CheckFeatureEnabled: (_c, cb) => cb(null, { enabled: true }),
            GetGroupRules: (_c, cb) => cb(null, { group_id: VALID_GROUP_ID, features: { MEDIA: true } })
        },
        fs.readFileSync(groupCertPath),
        fs.readFileSync(groupKeyPath)
    );

    const mockAuth = await startMock(
        authObj.circleup.auth.v1.AuthService.service,
        {
            GetUserDetails: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "media-service");
                assert.equal(call.metadata.get("x-service-key")[0], KEYS.MEDIA_TO_AUTH_GRPC_KEY);
                cb(null, { user_id: VALID_USER_ID, username: "alice", display_name: "Alice" });
            },
            CheckUserStatus: (_c, cb) => cb(null, { exists: true, active: true }),
            GetUserProfile: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" }),
            GetUsersByIds: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" })
        },
        fs.readFileSync(authCertPath),
        fs.readFileSync(authKeyPath)
    );

    try {
        process.env.GROUP_GRPC_HOST = "127.0.0.1";
        process.env.GROUP_GRPC_PORT = String(mockGroup.port);
        process.env.GROUP_GRPC_CA_PATH = caCertPath;
        process.env.GROUP_GRPC_TLS_SERVER_NAME = "group-service";
        process.env.GROUP_GRPC_TLS_ENABLED = "true";

        process.env.AUTH_GRPC_HOST = "127.0.0.1";
        process.env.AUTH_GRPC_PORT = String(mockAuth.port);
        process.env.AUTH_GRPC_CA_PATH = caCertPath;
        process.env.AUTH_GRPC_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_GRPC_TLS_ENABLED = "true";

        // Canonical GetStorageLimit via groupService wrapper + retry recovery
        const storage = await groupService.getStorageLimit(VALID_GROUP_ID, VALID_USER_ID, TEST_JWT, { retryDelayMs: 5 });
        assert.equal(storage.limitBytes, 104857600);
        assert.equal(storage.overLimit, false);
        assert.equal(groupRetryCount, 2);

        // Wrong CA rejection
        process.env.AUTH_GRPC_CA_PATH = wrongCaPath;
        await assert.rejects(
            () => authClient.checkUserStatus(VALID_USER_ID, { maxAttempts: 1 }),
            (e) => e.code === "AUTH_UNAVAILABLE"
        );
        process.env.AUTH_GRPC_CA_PATH = caCertPath;

        // Auth details & status
        const status = await authClient.checkUserStatus(VALID_USER_ID);
        assert.deepEqual(status, { exists: true, active: true });
        const details = await authClient.getUserDetails(VALID_USER_ID);
        assert.equal(details.username, "alice");
    } finally {
        groupClient.closeGroupClient();
        authClient.closeAuthClient();
        await new Promise((r) => mockGroup.srv.tryShutdown(r));
        await new Promise((r) => mockAuth.srv.tryShutdown(r));
    }
});
