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
process.env.MESSAGING_TO_AUTH_GRPC_KEY = "a".repeat(64);
process.env.MESSAGING_TO_GROUP_GRPC_KEY = "b".repeat(64);

const authClient = await import(`${SERVICE_DIR}/src/grpc/auth.client.js`);
const groupClient = await import(`${SERVICE_DIR}/src/grpc/group.client.js`);
const { loadProtoFile } = await import(`${SERVICE_DIR}/src/utils/grpcUtils.js`);

const USER_1 = "11111111-1111-4111-8111-111111111111";
const GROUP_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TEST_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0In0.sig";

let tmpDir;
let caCertPath;
let wrongCaPath;
let authCertPath;
let authKeyPath;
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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "circleup-messaging-tls-"));
    caCertPath = path.join(tmpDir, "ca.pem");
    const caKeyPath = path.join(tmpDir, "ca.key");
    execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", caKeyPath, "-out", caCertPath, "-days", "2", "-subj", "/CN=CircleUp-Test-CA"
    ], { stdio: "ignore" });

    wrongCaPath = path.join(tmpDir, "wrong-ca.pem");
    const wrongCaKey = path.join(tmpDir, "wrong-ca.key");
    execFileSync("openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes",
        "-keyout", wrongCaKey, "-out", wrongCaPath, "-days", "2", "-subj", "/CN=Wrong-CA"
    ], { stdio: "ignore" });

    ({ crtPath: authCertPath, keyPath: authKeyPath } = generateCert(tmpDir, "auth", "auth-user-service", caCertPath, caKeyPath));
    ({ crtPath: groupCertPath, keyPath: groupKeyPath } = generateCert(tmpDir, "group", "group-service", caCertPath, caKeyPath));
});

after(() => {
    authClient.closeAuthClient();
    groupClient.closeGroupClient();
    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test("Messaging Auth & Group TLS gRPC clients enforce CA validation, directional keys, JWT forwarding, and retries", async () => {
    const authObj = loadProtoFile(path.join(SERVICE_DIR, "src/proto/auth.proto"));
    const groupObj = loadProtoFile(path.join(SERVICE_DIR, "src/proto/group.proto"));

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

    let statusAttempts = 0;
    const mockAuth = await startMock(
        authObj.circleup.auth.v1.AuthService.service,
        {
            CheckUserStatus: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "messaging-service");
                assert.equal(call.metadata.get("x-service-key")[0], process.env.MESSAGING_TO_AUTH_GRPC_KEY);
                assert.equal(call.metadata.get("authorization").length, 0);
                statusAttempts += 1;
                if (statusAttempts === 1) {
                    return cb({ code: grpc.status.UNAVAILABLE, message: "transient" });
                }
                return cb(null, { exists: true, active: true });
            },
            GetUserDetails: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "messaging-service");
                cb(null, { user_id: USER_1, username: "alice", display_name: "Alice" });
            },
            GetUserProfile: (_c, cb) => cb({ code: grpc.status.UNAUTHENTICATED, message: "denied" }),
            GetUsersByIds: (_c, cb) => cb({ code: grpc.status.UNAUTHENTICATED, message: "denied" })
        },
        fs.readFileSync(authCertPath),
        fs.readFileSync(authKeyPath)
    );

    const mockGroup = await startMock(
        groupObj.circleup.group.v1.GroupService.service,
        {
            CheckGroupExists: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "messaging-service");
                assert.equal(call.metadata.get("x-service-key")[0], process.env.MESSAGING_TO_GROUP_GRPC_KEY);
                assert.equal(call.metadata.get("authorization").length, 0);
                cb(null, { exists: true });
            },
            CheckMembership: (call, cb) => {
                assert.equal(call.metadata.get("x-service-name")[0], "messaging-service");
                assert.equal(call.metadata.get("authorization")[0], `Bearer ${TEST_JWT}`);
                assert.equal(call.metadata.get("x-request-id")[0], "msg-grp-req-1");
                cb(null, { is_member: true, role: "OWNER" });
            },
            CheckGroupPermission: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" }),
            GetStorageLimit: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" }),
            CheckFeatureEnabled: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" }),
            GetGroupRules: (_c, cb) => cb({ code: grpc.status.PERMISSION_DENIED, message: "denied" })
        },
        fs.readFileSync(groupCertPath),
        fs.readFileSync(groupKeyPath)
    );

    try {
        process.env.AUTH_GRPC_HOST = "127.0.0.1";
        process.env.AUTH_GRPC_PORT = String(mockAuth.port);
        process.env.AUTH_GRPC_CA_PATH = caCertPath;
        process.env.AUTH_GRPC_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_GRPC_TLS_ENABLED = "true";

        process.env.GROUP_GRPC_HOST = "127.0.0.1";
        process.env.GROUP_GRPC_PORT = String(mockGroup.port);
        process.env.GROUP_GRPC_CA_PATH = caCertPath;
        process.env.GROUP_GRPC_TLS_SERVER_NAME = "group-service";
        process.env.GROUP_GRPC_TLS_ENABLED = "true";

        const status = await authClient.checkUserStatus(USER_1, { retryDelayMs: 5 });
        assert.deepEqual(status, { exists: true, active: true });
        assert.equal(statusAttempts, 2);

        const details = await authClient.getUserDetails(USER_1);
        assert.equal(details.username, "alice");

        const exists = await groupClient.checkGroupExists(GROUP_1);
        assert.equal(exists.exists, true);

        const membership = await groupClient.checkMembership(GROUP_1, USER_1, TEST_JWT, { requestId: "msg-grp-req-1" });
        assert.deepEqual(membership, { is_member: true, role: "OWNER" });

        // Wrong CA rejects connection cleanly
        process.env.GROUP_GRPC_CA_PATH = wrongCaPath;
        await assert.rejects(
            () => groupClient.checkMembership(GROUP_1, USER_1, TEST_JWT, { maxAttempts: 1 }),
            (e) => e.code === "GROUP_UNAVAILABLE"
        );
        process.env.GROUP_GRPC_CA_PATH = caCertPath;

        // Disabling TLS throws config error
        process.env.AUTH_GRPC_TLS_ENABLED = "false";
        await assert.rejects(
            () => authClient.checkUserStatus(USER_1),
            (e) => e.code === "AUTH_CONFIG_ERROR"
        );
        process.env.AUTH_GRPC_TLS_ENABLED = "true";

        // Reusing directional key across clients fails closed
        process.env.MESSAGING_TO_GROUP_GRPC_KEY = process.env.MESSAGING_TO_AUTH_GRPC_KEY;
        await assert.rejects(
            () => groupClient.checkGroupExists(GROUP_1),
            (e) => e.code === "GROUP_CONFIG_ERROR" && /must be distinct/.test(e.message)
        );
        process.env.MESSAGING_TO_GROUP_GRPC_KEY = "b".repeat(64);
    } finally {
        authClient.closeAuthClient();
        groupClient.closeGroupClient();
        await new Promise((r) => mockAuth.srv.tryShutdown(r));
        await new Promise((r) => mockGroup.srv.tryShutdown(r));
    }
});
