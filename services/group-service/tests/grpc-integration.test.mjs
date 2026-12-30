import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.DOTENV_CONFIG_PATH ||= os.devNull;
process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SECRET_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_SCHEMA ||= "group_service";
process.env.AUTH_SUPABASE_URL ||= "https://example.supabase.co";
process.env.AUTH_SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";
process.env.NODE_ENV = "test";

const VALID_GROUP_ID = "11111111-1111-4111-8111-111111111111";
const VALID_USER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_USER_ID = "33333333-3333-4333-8333-333333333333";
const VALID_MEDIA_ID = "44444444-4444-4444-8444-444444444444";

const KEYS = {
    MEDIA_SERVICE_GRPC_KEY: "1".repeat(64),
    LOCATION_SERVICE_GRPC_KEY: "2".repeat(64),
    AUTH_TO_GROUP_GRPC_KEY: "3".repeat(64),
    MESSAGING_TO_GROUP_GRPC_KEY: "7".repeat(64),
    GROUP_TO_AUTH_GRPC_KEY: "4".repeat(64),
    GROUP_TO_LOCATION_GRPC_KEY: "5".repeat(64),
    GROUP_TO_MEDIA_GRPC_KEY: "6".repeat(64)
};

Object.assign(process.env, KEYS);

const toUrl = (p) => pathToFileURL(p).href;
const { grpc, groupProto } = await import(toUrl(`${SERVICE_DIR}/src/grpc/grpc.config.js`));
const { createAuthenticateCall } = await import(toUrl(`${SERVICE_DIR}/src/grpc/grpc.auth.js`));
const {
    createGroupGrpcServer,
    validateGrpcServerConfig,
    startGrpcServer,
    stopGrpcServer
} = await import(toUrl(`${SERVICE_DIR}/src/grpc/grpc.server.js`));
const authClient = await import(toUrl(`${SERVICE_DIR}/src/grpc/auth.client.js`));
const mediaClient = await import(toUrl(`${SERVICE_DIR}/src/grpc/media.client.js`));
const locationClient = await import(toUrl(`${SERVICE_DIR}/src/grpc/location.client.js`));

let tmpDir;
let caCertPath;
let wrongCaPath;
let groupCertPath;
let groupKeyPath;
let authCertPath;
let authKeyPath;
let mediaCertPath;
let mediaKeyPath;
let locationCertPath;
let locationKeyPath;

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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "circleup-group-test-"));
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

    ({ crtPath: groupCertPath, keyPath: groupKeyPath } = generateCert(tmpDir, "group", "group-service", caCertPath, caKeyPath));
    ({ crtPath: authCertPath, keyPath: authKeyPath } = generateCert(tmpDir, "auth", "auth-user-service", caCertPath, caKeyPath));
    ({ crtPath: mediaCertPath, keyPath: mediaKeyPath } = generateCert(tmpDir, "media", "media-service", caCertPath, caKeyPath));
    ({ crtPath: locationCertPath, keyPath: locationKeyPath } = generateCert(tmpDir, "location", "location-service", caCertPath, caKeyPath));
});

after(() => {
    authClient.closeAuthClient();
    mediaClient.closeMediaClient();
    locationClient.closeLocationClient();
    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Group gRPC server validates fail-closed config and rejects duplicate/invalid keys or missing TLS", () => {
    assert.throws(
        () => validateGrpcServerConfig({
            GRPC_PORT: "50052",
            MEDIA_SERVICE_GRPC_KEY: KEYS.MEDIA_SERVICE_GRPC_KEY,
            LOCATION_SERVICE_GRPC_KEY: KEYS.LOCATION_SERVICE_GRPC_KEY,
            AUTH_TO_GROUP_GRPC_KEY: KEYS.AUTH_TO_GROUP_GRPC_KEY,
            GRPC_TLS_CERT_PATH: "/nonexistent/group.crt",
            GRPC_TLS_KEY_PATH: groupKeyPath
        }),
        /certificate file not found/
    );

    assert.throws(
        () => validateGrpcServerConfig({
            GRPC_PORT: "50052",
            MEDIA_SERVICE_GRPC_KEY: KEYS.MEDIA_SERVICE_GRPC_KEY,
            LOCATION_SERVICE_GRPC_KEY: KEYS.LOCATION_SERVICE_GRPC_KEY,
            AUTH_TO_GROUP_GRPC_KEY: KEYS.MEDIA_SERVICE_GRPC_KEY,
            GRPC_TLS_CERT_PATH: groupCertPath,
            GRPC_TLS_KEY_PATH: groupKeyPath
        }),
        /must be(?: a)? distinct/
    );

    assert.throws(
        () => validateGrpcServerConfig({
            GRPC_PORT: "50052",
            MEDIA_SERVICE_GRPC_KEY: KEYS.MEDIA_SERVICE_GRPC_KEY,
            LOCATION_SERVICE_GRPC_KEY: KEYS.LOCATION_SERVICE_GRPC_KEY,
            AUTH_TO_GROUP_GRPC_KEY: KEYS.AUTH_TO_GROUP_GRPC_KEY,
            MESSAGING_TO_GROUP_GRPC_KEY: KEYS.AUTH_TO_GROUP_GRPC_KEY,
            GRPC_TLS_CERT_PATH: groupCertPath,
            GRPC_TLS_KEY_PATH: groupKeyPath
        }),
        /must be(?: a)? distinct/
    );

    assert.throws(
        () => validateGrpcServerConfig({
            NODE_ENV: "production",
            GRPC_PORT: "50052",
            MEDIA_SERVICE_GRPC_KEY: KEYS.MEDIA_SERVICE_GRPC_KEY,
            LOCATION_SERVICE_GRPC_KEY: KEYS.LOCATION_SERVICE_GRPC_KEY,
            AUTH_TO_GROUP_GRPC_KEY: KEYS.AUTH_TO_GROUP_GRPC_KEY,
            GRPC_TLS_CERT_PATH: groupCertPath,
            GRPC_TLS_KEY_PATH: groupKeyPath
        }),
        /MESSAGING_TO_GROUP_GRPC_KEY/
    );
});

test("Group gRPC server enforces TLS, directional keys, per-service RPC allowlists, user JWTs, and graceful shutdown", async () => {
    const mockAuthSupabase = {
        auth: {
            getUser: async (token) => {
                if (token === "valid-user-jwt") {
                    return { data: { user: { id: VALID_USER_ID } }, error: null };
                }
                return { data: { user: null }, error: { status: 401, message: "bad jwt" } };
            }
        }
    };

    const authenticate = createAuthenticateCall(KEYS, mockAuthSupabase);
    const { server } = createGroupGrpcServer(authenticate);
    const { port } = await startGrpcServer({
        server,
        env: {
            ...KEYS,
            GRPC_HOST: "127.0.0.1",
            GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: groupCertPath,
            GRPC_TLS_KEY_PATH: groupKeyPath
        }
    });

    const caBuf = fs.readFileSync(caCertPath);
    const client = new groupProto.GroupService(
        `127.0.0.1:${port}`,
        grpc.credentials.createSsl(caBuf),
        {
            "grpc.ssl_target_name_override": "group-service",
            "grpc.default_authority": "group-service"
        }
    );

    const callRpc = (method, req, meta) =>
        new Promise((resolve) => {
            client[method](req, meta, (err, res) => resolve({ err, res }));
        });

    try {
        // 1. Missing credentials -> UNAUTHENTICATED
        const noAuth = await callRpc("CheckGroupExists", { group_id: VALID_GROUP_ID }, new grpc.Metadata());
        assert.equal(noAuth.err?.code, grpc.status.UNAUTHENTICATED);

        // 2. Wrong directional key -> UNAUTHENTICATED
        const badKeyMeta = new grpc.Metadata();
        badKeyMeta.set("x-service-name", "auth-user-service");
        badKeyMeta.set("x-service-key", KEYS.MEDIA_SERVICE_GRPC_KEY);
        const badKey = await callRpc("CheckGroupExists", { group_id: VALID_GROUP_ID }, badKeyMeta);
        assert.equal(badKey.err?.code, grpc.status.UNAUTHENTICATED);

        // 3. auth-user-service authorized for CheckGroupExists, invalid UUID -> INVALID_ARGUMENT
        const authMeta = new grpc.Metadata();
        authMeta.set("x-service-name", "auth-user-service");
        authMeta.set("x-service-key", KEYS.AUTH_TO_GROUP_GRPC_KEY);
        authMeta.set("x-request-id", "req-test-123");
        const invalidUuidRes = await callRpc("CheckGroupExists", { group_id: "not-a-uuid" }, authMeta);
        assert.equal(invalidUuidRes.err?.code, grpc.status.INVALID_ARGUMENT);

        // 4. location-service restricted to CheckMembership -> PERMISSION_DENIED on CheckGroupExists
        const locMeta = new grpc.Metadata();
        locMeta.set("x-service-name", "location-service");
        locMeta.set("x-service-key", KEYS.LOCATION_SERVICE_GRPC_KEY);
        const locDenied = await callRpc("CheckGroupExists", { group_id: VALID_GROUP_ID }, locMeta);
        assert.equal(locDenied.err?.code, grpc.status.PERMISSION_DENIED);

        // 5. location-service CheckMembership requires valid JWT matching user_id
        locMeta.set("authorization", "Bearer valid-user-jwt");
        const mismatch = await callRpc("CheckMembership", {
            group_id: VALID_GROUP_ID,
            user_id: OTHER_USER_ID
        }, locMeta);
        assert.equal(mismatch.err?.code, grpc.status.PERMISSION_DENIED);

        // 6. Valid auth-user-service CheckFeatureEnabled passes auth and returns UNIMPLEMENTED (or validation error) before DB
        authMeta.set("authorization", "Bearer bad-jwt");
        const badJwt = await callRpc("CheckMembership", {
            group_id: VALID_GROUP_ID,
            user_id: VALID_USER_ID
        }, authMeta);
        assert.equal(badJwt.err?.code, grpc.status.UNAUTHENTICATED);

        // 7. messaging-service restricted to CheckGroupExists and CheckMembership ONLY
        const msgMeta = new grpc.Metadata();
        msgMeta.set("x-service-name", "messaging-service");
        msgMeta.set("x-service-key", KEYS.MESSAGING_TO_GROUP_GRPC_KEY);
        msgMeta.set("authorization", "Bearer valid-user-jwt");

        const msgInvalidExists = await callRpc("CheckGroupExists", { group_id: "not-a-uuid" }, msgMeta);
        assert.equal(msgInvalidExists.err?.code, grpc.status.INVALID_ARGUMENT);

        const msgMismatch = await callRpc("CheckMembership", {
            group_id: VALID_GROUP_ID,
            user_id: OTHER_USER_ID
        }, msgMeta);
        assert.equal(msgMismatch.err?.code, grpc.status.PERMISSION_DENIED);

        for (const deniedMethod of [
            ["CheckGroupPermission", { group_id: VALID_GROUP_ID, user_id: VALID_USER_ID, permission: "send_message" }],
            ["GetStorageLimit", { group_id: VALID_GROUP_ID, user_id: VALID_USER_ID }],
            ["CheckFeatureEnabled", { group_id: VALID_GROUP_ID, user_id: VALID_USER_ID, feature: "chat" }],
            ["GetGroupRules", { group_id: VALID_GROUP_ID, user_id: VALID_USER_ID }]
        ]) {
            const denied = await callRpc(deniedMethod[0], deniedMethod[1], msgMeta);
            assert.equal(denied.err?.code, grpc.status.PERMISSION_DENIED);
        }
    } finally {
        client.close();
        await stopGrpcServer(server);
    }
});

test("Group outgoing auth, media, and location TLS clients validate inputs, enforce TLS CA/SAN, retry transiently, and shut down cleanly", async () => {
    const authDef = await import(toUrl(`${SERVICE_DIR}/src/utils/grpcUtils.js`));
    const authObj = authDef.loadProtoFile(path.resolve(SERVICE_DIR, "../../proto/auth.proto"));
    const mediaObj = authDef.loadProtoFile(path.resolve(SERVICE_DIR, "../../proto/media.proto"));
    const locObj = authDef.loadProtoFile(path.resolve(SERVICE_DIR, "../../proto/location.proto"));

    const startMockTls = (serviceDef, impl, cert, key) =>
        new Promise((resolve, reject) => {
            const srv = new grpc.Server();
            srv.addService(serviceDef, impl);
            srv.bindAsync(
                "127.0.0.1:0",
                grpc.ServerCredentials.createSsl(null, [{ private_key: key, cert_chain: cert }], false),
                (err, port) => (err ? reject(err) : resolve({ srv, port }))
            );
        });

    let authAttempts = 0;
    let capturedAuthReqId = null;
    const mockAuth = await startMockTls(
        authObj.circleup.auth.v1.AuthService.service,
        {
            GetUserProfile: (call, cb) => {
                authAttempts += 1;
                capturedAuthReqId = call.metadata.get("x-request-id")[0];
                if (authAttempts === 1) {
                    return cb({ code: grpc.status.UNAVAILABLE, message: "transient" });
                }
                assert.equal(call.metadata.get("x-service-name")[0], "group-service");
                assert.equal(call.metadata.get("x-service-key")[0], KEYS.GROUP_TO_AUTH_GRPC_KEY);
                return cb(null, { profile: { id: VALID_USER_ID, email: "u@example.com" } });
            },
            GetUsersByIds: (call, cb) => {
                return cb(null, { profiles: call.request.user_ids.map((id) => ({ id })) });
            },
            GetUserDetails: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" }),
            CheckUserStatus: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" })
        },
        fs.readFileSync(authCertPath),
        fs.readFileSync(authKeyPath)
    );

    const mockMedia = await startMockTls(
        mediaObj.circleup.media.v1.MediaService.service,
        {
            GetGroupMediaCount: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "group-service");
                assert.equal(call.metadata.get("x-service-key")[0], KEYS.GROUP_TO_MEDIA_GRPC_KEY);
                return cb(null, { count: 4 });
            },
            DeleteGroupMedia: (_call, cb) => cb(null, { success: true, deleted_count: 2 }),
            GetGroupStorageUsage: (_c, cb) => cb(null, { group_id: VALID_GROUP_ID, total_bytes: 100 }),
            GetGroupMediaSummary: (_c, cb) => cb(null, { group_id: VALID_GROUP_ID, media_count: 4, total_bytes: 100 }),
            GetMemberStorageUsage: (_c, cb) => cb(null, { group_id: VALID_GROUP_ID, user_id: VALID_USER_ID, total_bytes: 50 }),
            GetGroupMedia: (_c, cb) => cb(null, { media: [] }),
            GetGroupProfileMedia: (_c, cb) => cb(null, { media_id: VALID_MEDIA_ID, file_url: "https://example.com/a.webp" }),
            UpdateGroupProfileMedia: (_c, cb) => cb(null, { success: true, message: "ok" }),
            DeleteGroupProfileMedia: (_c, cb) => cb(null, { success: true, message: "ok" })
        },
        fs.readFileSync(mediaCertPath),
        fs.readFileSync(mediaKeyPath)
    );

    const mockLocation = await startMockTls(
        locObj.circleup.location.v1.LocationService.service,
        {
            DeleteGroupLocationData: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "group-service");
                assert.equal(call.metadata.get("x-service-key")[0], KEYS.GROUP_TO_LOCATION_GRPC_KEY);
                return cb(null, {
                    success: true,
                    message: "deleted",
                    deleted_live_locations_count: 1,
                    deleted_pins_count: 2
                });
            },
            StopMemberLocation: (_c, cb) => cb(null, { success: true, message: "stopped", stopped_count: 1 }),
            GetGroupLiveLocations: (_c, cb) => cb(null, { locations: [] }),
            GetGroupPins: (_c, cb) => cb(null, { pins: [] }),
            StopUserLocationSharing: (_c, cb) => cb({ code: grpc.status.UNAUTHENTICATED, message: "denied" })
        },
        fs.readFileSync(locationCertPath),
        fs.readFileSync(locationKeyPath)
    );

    try {
        process.env.AUTH_GRPC_HOST = "127.0.0.1";
        process.env.AUTH_GRPC_PORT = String(mockAuth.port);
        process.env.AUTH_GRPC_CA_PATH = caCertPath;
        process.env.AUTH_GRPC_TLS_SERVER_NAME = "auth-user-service";

        process.env.MEDIA_GRPC_HOST = "127.0.0.1";
        process.env.MEDIA_GRPC_PORT = String(mockMedia.port);
        process.env.MEDIA_GRPC_CA_PATH = caCertPath;
        process.env.MEDIA_GRPC_TLS_SERVER_NAME = "media-service";

        process.env.LOCATION_GRPC_HOST = "127.0.0.1";
        process.env.LOCATION_GRPC_PORT = String(mockLocation.port);
        process.env.LOCATION_GRPC_CA_PATH = caCertPath;
        process.env.LOCATION_GRPC_TLS_SERVER_NAME = "location-service";

        // Auth client: retry on UNAVAILABLE + x-request-id forwarding + batch deduplication
        const prof = await authClient.getUserProfile(VALID_USER_ID, {
            retryDelayMs: 5,
            requestId: "corr-auth-1"
        });
        assert.equal(prof.profile.id, VALID_USER_ID);
        assert.equal(authAttempts, 2);
        assert.equal(capturedAuthReqId, "corr-auth-1");

        const batch = await authClient.getUsersByIds([VALID_USER_ID.toUpperCase(), VALID_USER_ID]);
        assert.equal(batch.profiles.length, 1);

        await assert.rejects(
            () => authClient.getUsersByIds(Array.from({ length: 101 }, () => VALID_USER_ID)),
            (e) => e.statusCode === 400 && e.code === "INVALID_BATCH_SIZE"
        );

        // Wrong CA rejection
        process.env.MEDIA_GRPC_CA_PATH = wrongCaPath;
        await assert.rejects(
            () => mediaClient.getGroupMediaCount(VALID_GROUP_ID, { maxAttempts: 1 }),
            (e) => e.code === "MEDIA_UNAVAILABLE"
        );
        process.env.MEDIA_GRPC_CA_PATH = caCertPath;

        // Valid Media & Location calls
        const countRes = await mediaClient.getGroupMediaCount(VALID_GROUP_ID);
        assert.equal(countRes.count, 4);

        const delLocRes = await locationClient.deleteGroupLocationData(VALID_GROUP_ID);
        assert.equal(delLocRes.deleted_pins_count, 2);

        // Invalid UUID validation before RPC
        await assert.rejects(
            () => mediaClient.deleteGroupMedia("bad-uuid"),
            (e) => e.statusCode === 400
        );
    } finally {
        authClient.closeAuthClient();
        mediaClient.closeMediaClient();
        locationClient.closeLocationClient();
        await new Promise((r) => mockAuth.srv.tryShutdown(r));
        await new Promise((r) => mockMedia.srv.tryShutdown(r));
        await new Promise((r) => mockLocation.srv.tryShutdown(r));
    }
});
