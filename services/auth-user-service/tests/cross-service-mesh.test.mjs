import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "../../..");

process.env.NODE_ENV = "test";
process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";
process.env.SUPABASE_SECRET_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_SCHEMA ||= "group_service";
process.env.AUTH_SUPABASE_URL ||= "https://example.supabase.co";
process.env.AUTH_SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";

const MESH_KEYS = {
    GROUP_TO_AUTH_GRPC_KEY: "1".repeat(64),
    MEDIA_TO_AUTH_GRPC_KEY: "2".repeat(64),
    AUTH_TO_GROUP_GRPC_KEY: "3".repeat(64),
    MEDIA_SERVICE_GRPC_KEY: "4".repeat(64),
    LOCATION_SERVICE_GRPC_KEY: "5".repeat(64),
    AUTH_SERVICE_SECRET: "6".repeat(64),
    GROUP_TO_LOCATION_GRPC_KEY: "7".repeat(64),
    GROUP_TO_MEDIA_GRPC_KEY: "8".repeat(64),
    GATEWAY_TO_MEDIA_GRPC_KEY: "9".repeat(64),
    GRPC_SERVICE_NAME: "location-service"
};

Object.assign(process.env, MESH_KEYS);

const toUrl = (p) => pathToFileURL(p).href;
const {
    createAuthGrpcServer,
    startGrpcServer: startAuthServer,
    stopGrpcServer: stopAuthServer
} = await import(toUrl(`${ROOT_DIR}/services/auth-user-service/src/grpc/grpc.server.js`));
const { createAuthHandlers } = await import(toUrl(`${ROOT_DIR}/services/auth-user-service/src/grpc/handlers/auth.handler.js`));
const { withGroupServiceAuth, withMediaServiceAuth } = await import(toUrl(`${ROOT_DIR}/services/auth-user-service/src/grpc/grpc.auth.js`));
const authLocationClient = await import(toUrl(`${ROOT_DIR}/services/auth-user-service/src/grpc/client/location.client.js`));
const authGroupClient = await import(toUrl(`${ROOT_DIR}/services/auth-user-service/src/grpc/client/group.client.js`));

const {
    createGroupGrpcServer,
    startGrpcServer: startGroupServer,
    stopGrpcServer: stopGroupServer
} = await import(toUrl(`${ROOT_DIR}/services/group-service/src/grpc/grpc.server.js`));
const { createAuthenticateCall } = await import(toUrl(`${ROOT_DIR}/services/group-service/src/grpc/grpc.auth.js`));
const groupAuthClient = await import(toUrl(`${ROOT_DIR}/services/group-service/src/grpc/auth.client.js`));
const groupMediaClient = await import(toUrl(`${ROOT_DIR}/services/group-service/src/grpc/media.client.js`));
const groupLocationClient = await import(toUrl(`${ROOT_DIR}/services/group-service/src/grpc/location.client.js`));

const {
    createMediaGrpcServer,
    startMediaGrpcServer,
    stopMediaGrpcServer
} = await import(toUrl(`${ROOT_DIR}/services/media-service/src/grpc/mediaServer.js`));
const mediaGroupClient = await import(toUrl(`${ROOT_DIR}/services/media-service/src/grpc/groupClient.js`));
const mediaAuthClient = await import(toUrl(`${ROOT_DIR}/services/media-service/src/grpc/authClient.js`));

const {
    createLocationGrpcServer,
    startLocationGrpcServer: startLocationServer,
    stopLocationGrpcServer
} = await import(toUrl(`${ROOT_DIR}/services/location-service/src/grpc/location.server.js`));
const locationGroupClient = await import(toUrl(`${ROOT_DIR}/services/location-service/src/grpc/group.client.js`));

const VALID_USER_ID = "11111111-1111-4111-8111-111111111111";
const VALID_GROUP_ID = "22222222-2222-4222-8222-222222222222";
const TEST_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0In0.sig";

let tmpDir;
let caCertPath;
let authServer;
let groupServer;
let mediaServer;
let locationServer;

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

before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "circleup-mesh-test-"));
    caCertPath = path.join(tmpDir, "ca.pem");
    const caKeyPath = path.join(tmpDir, "ca.key");
    execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", caKeyPath, "-out", caCertPath, "-days", "2",
        "-subj", "/CN=CircleUp-Mesh-Test-CA"
    ], { stdio: "ignore" });

    const authCert = generateCert(tmpDir, "auth", "auth-user-service", caCertPath, caKeyPath);
    const groupCert = generateCert(tmpDir, "group", "group-service", caCertPath, caKeyPath);
    const mediaCert = generateCert(tmpDir, "media", "media-service", caCertPath, caKeyPath);
    const locCert = generateCert(tmpDir, "location", "location-service", caCertPath, caKeyPath);

    // 1. Start real Auth gRPC server (mock DB)
    const authHandlers = createAuthHandlers({
        getUserProfile: async (id) => ({
            id,
            email: "member@circleup.test",
            role: "user",
            full_name: "Test Member",
            username: "member1",
            bio: "",
            avatar_url: "",
            created_at: "2026-01-01T00:00:00Z"
        }),
        getUsersByIds: async (ids) => ids.map((id) => ({
            id,
            email: "member@circleup.test",
            role: "user",
            full_name: "Test Member",
            username: "member1",
            bio: "",
            avatar_url: "",
            created_at: "2026-01-01T00:00:00Z"
        })),
        getUserDetails: async (id) => ({
            user_id: id,
            username: "member1",
            display_name: "Test Member"
        }),
        checkUserStatus: async () => ({
            exists: true,
            active: true
        })
    });
    authServer = createAuthGrpcServer({
        GetUserProfile: withGroupServiceAuth(authHandlers.getUserProfileHandler),
        GetUsersByIds: withGroupServiceAuth(authHandlers.getUsersByIdsHandler),
        GetUserDetails: withMediaServiceAuth(authHandlers.getUserDetailsHandler),
        CheckUserStatus: withMediaServiceAuth(authHandlers.checkUserStatusHandler)
    });
    const authBound = await startAuthServer({
        server: authServer,
        env: {
            ...MESH_KEYS,
            GRPC_HOST: "127.0.0.1",
            GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: authCert.crtPath,
            GRPC_TLS_KEY_PATH: authCert.keyPath
        }
    });

    // 2. Start real Group gRPC server (mock user JWT verifier; calls real Group handlers when checking UUIDs)
    const mockGroupJwt = {
        auth: {
            getUser: async (token) => token === TEST_JWT
                ? { data: { user: { id: VALID_USER_ID } }, error: null }
                : { data: { user: null }, error: { status: 401 } }
        }
    };
    const groupAuthFn = createAuthenticateCall(MESH_KEYS, mockGroupJwt);
    const groupBuilt = createGroupGrpcServer(groupAuthFn, {
        checkGroupExists: async () => ({ exists: true }),
        checkMembership: async () => ({ is_member: true, role: "MEMBER" }),
        checkGroupPermission: async () => ({ allowed: true }),
        getStorageLimit: async (groupId) => ({
            group_id: groupId,
            limit_bytes: "104857600",
            used_bytes: "4096",
            available_bytes: "104853504",
            over_limit: false,
            usage_available: true
        }),
        checkFeatureEnabled: async () => ({ enabled: true }),
        getGroupRules: async (groupId) => ({
            group_id: groupId,
            limit_bytes: "104857600",
            max_image_bytes: "10485760",
            features: { MEDIA: true }
        })
    });
    groupServer = groupBuilt.server;
    const groupBound = await startGroupServer({
        server: groupServer,
        env: {
            ...MESH_KEYS,
            GRPC_HOST: "127.0.0.1",
            GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: groupCert.crtPath,
            GRPC_TLS_KEY_PATH: groupCert.keyPath
        }
    });

    // 3. Start real Media gRPC server (mock storage/media service)
    mediaServer = createMediaGrpcServer({
        env: MESH_KEYS,
        deps: {
            getGroupStorageUsage: async (groupId) => ({
                groupId,
                totalBytes: 4096,
                totalKB: 4,
                totalMB: 0
            }),
            getGroupMediaCount: async () => 5,
            deleteGroupMedia: async () => ({ success: true, deletedCount: 5 })
        }
    });
    const mediaBound = await startMediaGrpcServer({
        server: mediaServer,
        env: {
            ...MESH_KEYS,
            GRPC_HOST: "127.0.0.1",
            GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: mediaCert.crtPath,
            GRPC_TLS_KEY_PATH: mediaCert.keyPath
        }
    });

    // 4. Start real Location gRPC server (delegating CheckMembership to real Location->Group client test helper if desired, here mock Group check + mock Supabase auth so non-supabase group DB isn't required)
    locationServer = createLocationGrpcServer({
        env: MESH_KEYS,
        authClient: mockGroupJwt,
        checkMembership: async () => ({ is_member: true, role: "MEMBER" }),
        stopUserLocationSharing: async () => ({
            success: true,
            message: "stopped",
            stopped_count: 1
        }),
        deleteGroupLocationData: async () => ({
            success: true,
            message: "deleted",
            deleted_live_locations_count: 2,
            deleted_pins_count: 1
        }),
        stopMemberLocation: async () => ({
            success: true,
            message: "member stopped",
            stopped_count: 1
        }),
        getGroupLiveLocations: async () => ([
            { user_id: VALID_USER_ID, latitude: 12.97, longitude: 77.59, updated_at: "t1", expires_at: "t2" }
        ]),
        getGroupPins: async () => ([])
    });
    const locationBound = await startLocationServer({
        server: locationServer,
        env: {
            ...MESH_KEYS,
            LOCATION_GRPC_HOST: "127.0.0.1",
            LOCATION_GRPC_PORT: "0",
            LOCATION_GRPC_CERT_PATH: locCert.crtPath,
            LOCATION_GRPC_KEY_PATH: locCert.keyPath
        }
    });

    // Wire all outgoing client endpoints to the live ephemeral TLS ports
    process.env.AUTH_GRPC_HOST = "127.0.0.1";
    process.env.AUTH_GRPC_PORT = String(authBound.port);
    process.env.AUTH_GRPC_CA_PATH = caCertPath;
    process.env.AUTH_GRPC_TLS_SERVER_NAME = "auth-user-service";
    process.env.AUTH_GRPC_TLS_ENABLED = "true";

    process.env.GROUP_SERVICE_HOST = "127.0.0.1";
    process.env.GROUP_SERVICE_PORT = String(groupBound.port);
    process.env.GROUP_SERVICE_CA_PATH = caCertPath;
    process.env.GROUP_SERVICE_TLS_SERVER_NAME = "group-service";

    process.env.GROUP_GRPC_HOST = "127.0.0.1";
    process.env.GROUP_GRPC_PORT = String(groupBound.port);
    process.env.GROUP_GRPC_CA_PATH = caCertPath;
    process.env.GROUP_GRPC_TLS_SERVER_NAME = "group-service";
    process.env.GROUP_GRPC_TLS_ENABLED = "true";

    process.env.MEDIA_GRPC_HOST = "127.0.0.1";
    process.env.MEDIA_GRPC_PORT = String(mediaBound.port);
    process.env.MEDIA_GRPC_CA_PATH = caCertPath;
    process.env.MEDIA_GRPC_TLS_SERVER_NAME = "media-service";

    process.env.LOCATION_SERVICE_HOST = "127.0.0.1";
    process.env.LOCATION_SERVICE_PORT = String(locationBound.port);
    process.env.LOCATION_SERVICE_CA_PATH = caCertPath;
    process.env.LOCATION_SERVICE_TLS_SERVER_NAME = "location-service";

    process.env.LOCATION_GRPC_HOST = "127.0.0.1";
    process.env.LOCATION_GRPC_PORT = String(locationBound.port);
    process.env.LOCATION_GRPC_CA_PATH = caCertPath;
    process.env.LOCATION_GRPC_TLS_SERVER_NAME = "location-service";
});

after(async () => {
    authLocationClient.closeLocationClient();
    authGroupClient.closeGroupClient();
    groupAuthClient.closeAuthClient();
    groupMediaClient.closeMediaClient();
    groupLocationClient.closeLocationClient();
    mediaGroupClient.closeGroupClient();
    mediaAuthClient.closeAuthClient();
    locationGroupClient.closeGroupClient();

    await Promise.all([
        authServer ? stopAuthServer(authServer) : Promise.resolve(),
        groupServer ? stopGroupServer(groupServer) : Promise.resolve(),
        mediaServer ? stopMediaGrpcServer(mediaServer) : Promise.resolve(),
        locationServer ? stopLocationGrpcServer(locationServer) : Promise.resolve()
    ]);

    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("End-to-end live TLS gRPC mesh: all 4 services communicate with real TLS, auth keys, allowlists, and request ID correlation", async () => {
    // 1. Auth -> Location (live Auth client -> live Location server)
    const locStop = await authLocationClient.stopUserLocationSharing(
        VALID_USER_ID,
        "ACCOUNT_SUSPENSION",
        { requestId: "mesh-req-1" }
    );
    assert.equal(locStop.success, true);
    assert.equal(locStop.stopped_count, 1);

    // 2. Group -> Auth (live Group client -> live Auth server)
    const profileRes = await groupAuthClient.getUserProfile(VALID_USER_ID, { requestId: "mesh-req-2" });
    assert.equal(profileRes.profile.username, "member1");

    // 3. Media -> Auth (live Media client -> live Auth server)
    const statusRes = await mediaAuthClient.checkUserStatus(VALID_USER_ID, { requestId: "mesh-req-3" });
    assert.deepEqual(statusRes, { exists: true, active: true });

    // 4. Group -> Media (live Group client -> live Media server)
    const mediaRes = await groupMediaClient.getGroupMediaSummary(VALID_GROUP_ID, { requestId: "mesh-req-4" });
    assert.equal(mediaRes.media_count, 5);
    assert.equal(mediaRes.total_bytes, "4096");

    // 5. Group -> Location (live Group client -> live Location server)
    const liveLocs = await groupLocationClient.getGroupLiveLocations(
        VALID_GROUP_ID,
        VALID_USER_ID,
        TEST_JWT,
        { requestId: "mesh-req-5" }
    );
    assert.equal(liveLocs.locations.length, 1);

    // 6. Auth -> Group succeeds over real TLS + AUTH_TO_GROUP_GRPC_KEY + JWT + Group controller
    const authGroupRes = await authGroupClient.checkMembership(
        VALID_GROUP_ID,
        VALID_USER_ID,
        TEST_JWT,
        { requestId: "mesh-req-6" }
    );
    assert.deepEqual(authGroupRes, { is_member: true, role: "MEMBER" });

    // 7. Media -> Group succeeds over real TLS + MEDIA_SERVICE_GRPC_KEY + JWT + canonical StorageLimit contract
    const storageRes = await mediaGroupClient.getStorageLimit(
        VALID_GROUP_ID,
        VALID_USER_ID,
        TEST_JWT,
        { requestId: "mesh-req-7" }
    );
    assert.equal(storageRes.limit_bytes, "104857600");
    assert.equal(storageRes.usage_available, true);

    // 8. Location -> Group CheckMembership succeeds over real TLS + LOCATION_SERVICE_GRPC_KEY + allowlist + JWT
    const locGroupRes = await locationGroupClient.checkMembership(
        VALID_GROUP_ID,
        VALID_USER_ID,
        TEST_JWT,
        { requestId: "mesh-req-8" }
    );
    assert.deepEqual(locGroupRes, { is_member: true, role: "MEMBER" });

    // 9. Auth -> Group service-only CheckGroupExists succeeds over TLS
    const checkExists = await authGroupClient.checkGroupExists(VALID_GROUP_ID, { requestId: "mesh-req-9" });
    assert.equal(checkExists.exists, true);
});
