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
process.env.SUPABASE_KEY ||= "sb_secret_test_placeholder";

const KEYS = {
    AUTH_SERVICE_SECRET: "1".repeat(64),
    GROUP_TO_LOCATION_GRPC_KEY: "2".repeat(64),
    LOCATION_SERVICE_GRPC_KEY: "3".repeat(64),
    GRPC_SERVICE_NAME: "location-service"
};

Object.assign(process.env, KEYS);

const {
    locationProto,
    validateLocationGrpcConfig,
    createLocationGrpcServer,
    startLocationGrpcServer,
    stopLocationGrpcServer
} = await import(`../src/grpc/location.server.js`);
const groupClient = await import(`../src/grpc/group.client.js`);
const { loadProtoFile } = await import(`../src/utils/grpcUtils.js`);

const VALID_GROUP_ID = "11111111-1111-4111-8111-111111111111";
const VALID_USER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_USER_ID = "33333333-3333-4333-8333-333333333333";
const TEST_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0In0.sig";

let tmpDir;
let caCertPath;
let wrongCaPath;
let locationCertPath;
let locationKeyPath;
let groupCertPath;
let groupKeyPath;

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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "circleup-location-test-"));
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

    ({ crtPath: locationCertPath, keyPath: locationKeyPath } = generateCert(tmpDir, "location", "location-service", caCertPath, caKeyPath));
    ({ crtPath: groupCertPath, keyPath: groupKeyPath } = generateCert(tmpDir, "group", "group-service", caCertPath, caKeyPath));
});

after(() => {
    groupClient.closeGroupClient();
    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Location gRPC server enforces key distinctness, 64-hex format, and TLS cert presence", () => {
    assert.throws(
        () => validateLocationGrpcConfig({
            AUTH_SERVICE_SECRET: KEYS.AUTH_SERVICE_SECRET,
            GROUP_TO_LOCATION_GRPC_KEY: KEYS.AUTH_SERVICE_SECRET,
            LOCATION_GRPC_CERT_PATH: locationCertPath,
            LOCATION_GRPC_KEY_PATH: locationKeyPath
        }),
        /must be distinct/
    );

    assert.throws(
        () => validateLocationGrpcConfig({
            AUTH_SERVICE_SECRET: "short",
            GROUP_TO_LOCATION_GRPC_KEY: KEYS.GROUP_TO_LOCATION_GRPC_KEY,
            LOCATION_GRPC_CERT_PATH: locationCertPath,
            LOCATION_GRPC_KEY_PATH: locationKeyPath
        }),
        /64-character hex|missing/
    );

    assert.throws(
        () => validateLocationGrpcConfig({
            GROUP_TO_LOCATION_GRPC_KEY: KEYS.GROUP_TO_LOCATION_GRPC_KEY,
            LOCATION_GRPC_CERT_PATH: locationCertPath,
            LOCATION_GRPC_KEY_PATH: locationKeyPath
        }),
        /AUTH_SERVICE_SECRET/
    );
});

test("Location gRPC server isolates auth-user-service and group-service RPCs over TLS", async () => {
    const server = createLocationGrpcServer({
        env: KEYS,
        authClient: {
            auth: {
                getUser: async (token) => token === TEST_JWT
                    ? { data: { user: { id: VALID_USER_ID } }, error: null }
                    : { data: { user: null }, error: { message: "bad" } }
            }
        },
        checkMembership: async (groupId, userId) => ({
            is_member: groupId === VALID_GROUP_ID && userId === VALID_USER_ID,
            role: "MEMBER"
        }),
        stopUserLocationSharing: async () => ({
            success: true,
            message: "stopped",
            stopped_count: 2
        }),
        deleteGroupLocationData: async () => ({
            success: true,
            message: "deleted",
            deleted_live_locations_count: 1,
            deleted_pins_count: 3
        }),
        stopMemberLocation: async () => ({
            success: true,
            message: "member stopped",
            stopped_count: 1
        }),
        getGroupLiveLocations: async () => ([
            { user_id: VALID_USER_ID, latitude: 10, longitude: 20, updated_at: "t1", expires_at: "t2" }
        ]),
        getGroupPins: async () => ([
            { id: VALID_MEDIA_ID, user_id: VALID_USER_ID, latitude: 10, longitude: 20, label: "Home", created_at: "t1" }
        ])
    });

    const VALID_MEDIA_ID = "44444444-4444-4444-8444-444444444444";
    const { port } = await startLocationGrpcServer({
        server,
        env: {
            ...KEYS,
            LOCATION_GRPC_HOST: "127.0.0.1",
            LOCATION_GRPC_PORT: "0",
            LOCATION_GRPC_CERT_PATH: locationCertPath,
            LOCATION_GRPC_KEY_PATH: locationKeyPath
        }
    });

    const client = new locationProto.LocationService(
        `127.0.0.1:${port}`,
        grpc.credentials.createSsl(fs.readFileSync(caCertPath)),
        {
            "grpc.ssl_target_name_override": "location-service",
            "grpc.default_authority": "location-service"
        }
    );

    const callRpc = (method, req, meta) =>
        new Promise((resolve) => {
            client[method](req, meta, (err, res) => resolve({ err, res }));
        });

    try {
        const authMeta = new grpc.Metadata();
        authMeta.set("x-service-name", "auth-user-service");
        authMeta.set("x-service-key", KEYS.AUTH_SERVICE_SECRET);
        authMeta.set("x-request-id", "loc-req-1");

        const stopRes = await callRpc("StopUserLocationSharing", {
            user_id: VALID_USER_ID,
            scope: "ALL_SESSIONS",
            reason: "ACCOUNT_DELETION"
        }, authMeta);
        assert.equal(stopRes.err, null);
        assert.equal(stopRes.res.stopped_count, 2);

        // auth-user-service cannot call Group cleanup RPCs
        const authCrossCall = await callRpc("DeleteGroupLocationData", { group_id: VALID_GROUP_ID }, authMeta);
        assert.equal(authCrossCall.err?.code, grpc.status.PERMISSION_DENIED);
        const readRequest = { group_id: VALID_GROUP_ID, user_id: VALID_USER_ID };
        const forbiddenRead = await callRpc("GetGroupPins", readRequest, authMeta);
        assert.equal(forbiddenRead.err?.code, grpc.status.PERMISSION_DENIED);
        const wrongKey = authMeta.clone();
        wrongKey.set("x-service-key", KEYS.GROUP_TO_LOCATION_GRPC_KEY);
        const invalidRead = await callRpc("GetGroupPins", readRequest, wrongKey);
        assert.equal(invalidRead.err?.code, grpc.status.UNAUTHENTICATED);
        const duplicate = authMeta.clone();
        duplicate.add("x-service-key", KEYS.AUTH_SERVICE_SECRET);
        const duplicateRead = await callRpc("GetGroupPins", readRequest, duplicate);
        assert.equal(duplicateRead.err?.code, grpc.status.UNAUTHENTICATED);

        // group-service cannot call StopUserLocationSharing
        const groupMeta = new grpc.Metadata();
        groupMeta.set("x-service-name", "group-service");
        groupMeta.set("x-service-key", KEYS.GROUP_TO_LOCATION_GRPC_KEY);
        const groupCrossCall = await callRpc("StopUserLocationSharing", {
            user_id: VALID_USER_ID,
            scope: "ALL_SESSIONS",
            reason: "ACCOUNT_DELETION"
        }, groupMeta);
        assert.equal(groupCrossCall.err?.code, grpc.status.PERMISSION_DENIED);

        // group-service cleanup + authorized read
        const delRes = await callRpc("DeleteGroupLocationData", { group_id: VALID_GROUP_ID }, groupMeta);
        assert.equal(delRes.err, null);
        assert.equal(delRes.res.deleted_pins_count, 3);

        groupMeta.set("authorization", `Bearer ${TEST_JWT}`);
        const readRes = await callRpc("GetGroupLiveLocations", {
            group_id: VALID_GROUP_ID,
            user_id: VALID_USER_ID
        }, groupMeta);
        assert.equal(readRes.err, null);
        assert.equal(readRes.res.locations.length, 1);

        // JWT user mismatch rejected
        const mismatch = await callRpc("GetGroupLiveLocations", {
            group_id: VALID_GROUP_ID,
            user_id: OTHER_USER_ID
        }, groupMeta);
        assert.equal(mismatch.err?.code, grpc.status.PERMISSION_DENIED);
    } finally {
        client.close();
        await stopLocationGrpcServer(server);
    }
});

test("Location outgoing group.client verifies TLS CA/SAN, UUIDs, retries, and shutdown", async () => {
    const groupObj = loadProtoFile(path.join(SERVICE_DIR, "src/proto/group.proto"));
    let attempts = 0;

    const mockGroup = await new Promise((resolve, reject) => {
        const srv = new grpc.Server();
        srv.addService(groupObj.circleup.group.v1.GroupService.service, {
            CheckMembership: (call, cb) => {
                attempts += 1;
                if (attempts === 1) {
                    return cb({ code: grpc.status.UNAVAILABLE, message: "retry" });
                }
                assert.equal(call.metadata.get("x-service-name")[0], "location-service");
                assert.equal(call.metadata.get("x-service-key")[0], KEYS.LOCATION_SERVICE_GRPC_KEY);
                assert.equal(call.metadata.get("authorization")[0], `Bearer ${TEST_JWT}`);
                cb(null, { is_member: true, role: "OWNER" });
            }
        });
        srv.bindAsync(
            "127.0.0.1:0",
            grpc.ServerCredentials.createSsl(
                null,
                [{ private_key: fs.readFileSync(groupKeyPath), cert_chain: fs.readFileSync(groupCertPath) }],
                false
            ),
            (err, port) => (err ? reject(err) : resolve({ srv, port }))
        );
    });

    try {
        process.env.GROUP_GRPC_HOST = "127.0.0.1";
        process.env.GROUP_GRPC_PORT = String(mockGroup.port);
        process.env.GROUP_GRPC_TLS_ENABLED = "true";
        process.env.GROUP_GRPC_CA_PATH = caCertPath;
        process.env.GROUP_GRPC_TLS_SERVER_NAME = "group-service";

        const res = await groupClient.checkMembership(VALID_GROUP_ID, VALID_USER_ID, TEST_JWT, {
            retryDelayMs: 5,
            requestId: "loc-group-1"
        });
        assert.equal(res.is_member, true);
        assert.equal(res.role, "OWNER");
        assert.equal(attempts, 2);

        process.env.GROUP_GRPC_CA_PATH = wrongCaPath;
        await assert.rejects(
            () => groupClient.checkMembership(VALID_GROUP_ID, VALID_USER_ID, TEST_JWT, { maxAttempts: 1 }),
            (e) => e.code === "GROUP_UNAVAILABLE"
        );
    } finally {
        groupClient.closeGroupClient();
        await new Promise((r) => mockGroup.srv.tryShutdown(r));
    }
});
