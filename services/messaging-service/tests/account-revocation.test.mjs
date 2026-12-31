import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { fileURLToPath } from "node:url";
import { io as ioClient } from "socket.io-client";

import { resolveRedisConfig, createMessagingRedisRuntime } from "../src/config/redis.js";
import {
    createInMemoryMessagingLifecycleStore,
    createMessagingAccountRevocation,
    validateMessagingLifecycleEvent
} from "../src/services/accountRevocation.js";
import {
    startMessagingGrpcServer,
    stopMessagingGrpcServer,
    validateMessagingGrpcConfig
} from "../src/grpc/messaging.server.js";
import { createApp } from "../src/app.js";
import { createMessagingSocketServer } from "../src/socket/socket.server.js";
import { createAuthenticateUser } from "../src/middleware/auth.middleware.js";
import { AppError } from "../src/utils/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../src/proto/messaging.proto");
const REDIS_URL = process.env.MESSAGING_TEST_REDIS_URL || "";

test("Messaging gRPC lifecycle server enforces TLS, distinct keys, allowlist, idempotency, stale protection, and retry recovery", async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-msg-rev-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const certPath = path.join(dir, "msg.crt");
    const keyPath = path.join(dir, "msg.key");
    execFileSync(process.env.OPENSSL_EXE || "openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
        "-keyout", keyPath, "-out", certPath
    ], { stdio: "pipe" });

    const authToMsgKey = randomBytes(32).toString("hex");
    const msgToAuthKey = randomBytes(32).toString("hex");
    assert.throws(() => validateMessagingGrpcConfig({
        NODE_ENV: "test",
        GRPC_PORT: "0",
        GRPC_TLS_CERT_PATH: certPath,
        GRPC_TLS_KEY_PATH: keyPath,
        AUTH_TO_MESSAGING_GRPC_KEY: authToMsgKey,
        MESSAGING_TO_AUTH_GRPC_KEY: authToMsgKey
    }), /must be distinct/);

    const userId = randomUUID();
    const store = createInMemoryMessagingLifecycleStore();
    let authStatus = { exists: true, active: false };
    let authDown = false;
    let disconnectFails = false;
    const disconnects = [];

    const revocation = createMessagingAccountRevocation({
        lifecycleStore: store,
        statusOf: async () => {
            if (authDown) throw new Error("auth down");
            return authStatus;
        },
        disconnectUserSockets: async (uid, status) => {
            if (disconnectFails) throw new Error("socket layer down");
            disconnects.push({ uid, status });
        }
    });

    const { server, port } = await startMessagingGrpcServer({
        accountRevocation: revocation,
        env: {
            NODE_ENV: "test",
            GRPC_HOST: "127.0.0.1",
            GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: certPath,
            GRPC_TLS_KEY_PATH: keyPath,
            AUTH_TO_MESSAGING_GRPC_KEY: authToMsgKey,
            MESSAGING_TO_AUTH_GRPC_KEY: msgToAuthKey
        }
    });
    t.after(() => stopMessagingGrpcServer(server));

    const def = protoLoader.loadSync(PROTO_PATH, { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
    const msgPkg = grpc.loadPackageDefinition(def).circleup.messaging.v1;
    const client = new msgPkg.MessagingService(`localhost:${port}`, grpc.credentials.createSsl(fs.readFileSync(certPath)));
    t.after(() => client.close());

    const invoke = (payload, metaEntries) => new Promise((resolve) => {
        const meta = new grpc.Metadata();
        for (const [k, v] of metaEntries) meta.add(k, v);
        client.NotifyAccountLifecycle(payload, meta, { deadline: Date.now() + 3000 }, (err, res) => resolve({ err, res }));
    });
    const okMeta = [["x-service-name", "auth-user-service"], ["x-service-key", authToMsgKey]];
    const nowIso = new Date().toISOString();

    // Authz rejections
    assert.equal((await invoke({}, [["x-service-name", "media-service"], ["x-service-key", authToMsgKey]])).err?.code, grpc.status.PERMISSION_DENIED);
    assert.equal((await invoke({}, [["x-service-name", "auth-user-service"], ["x-service-key", "0".repeat(64)]])).err?.code, grpc.status.UNAUTHENTICATED);
    assert.equal((await invoke({}, [...okMeta, ["x-service-key", authToMsgKey]])).err?.code, grpc.status.UNAUTHENTICATED);
    assert.equal((await invoke({ event_id: "bad", user_id: userId, status: "SUSPENDED", account_version: "1", occurred_at: nowIso }, okMeta)).err?.code, grpc.status.INVALID_ARGUMENT);
    assert.throws(() => validateMessagingLifecycleEvent({ event_id: randomUUID(), user_id: userId, status: "UNSPECIFIED", account_version: 1, occurred_at: nowIso }));

    // 1. Auth outage keeps event PENDING and returns UNAVAILABLE
    const ev1 = { event_id: randomUUID(), user_id: userId, status: "SUSPENDED", account_version: "2", occurred_at: nowIso };
    authDown = true;
    assert.equal((await invoke(ev1, okMeta)).err?.code, grpc.status.UNAVAILABLE);
    assert.equal(disconnects.length, 0);

    // 2. Duplicate retry when socket disconnect fails stays PENDING
    authDown = false;
    disconnectFails = true;
    assert.equal((await invoke(ev1, okMeta)).err?.code, grpc.status.UNAVAILABLE);

    // 3. Background drain completes revocation and marks user revoked
    disconnectFails = false;
    assert.deepEqual(await revocation.drainPendingRevocations(), { completed: 1, deferred: 0 });
    assert.equal(disconnects.length, 1);
    assert.equal(await revocation.isUserRevoked(userId), true);

    // 4. Duplicate COMPLETED returns duplicate=true without re-disconnecting
    assert.deepEqual((await invoke(ev1, okMeta)).res, { accepted: true, duplicate: true, stale: false });
    assert.equal(disconnects.length, 1);

    // 5. Stale ACTIVE event (< v2) never restores revoked access
    const staleActive = { event_id: randomUUID(), user_id: userId, status: "ACTIVE", account_version: "1", occurred_at: nowIso };
    authStatus = { exists: true, active: true };
    const staleRes = await invoke(staleActive, okMeta);
    assert.equal(staleRes.res?.stale, true);
    assert.equal(await revocation.isUserRevoked(userId), true);

    // 6. Newer ACTIVE event (v3) + live active Auth check restores access
    const restoreEv = { event_id: randomUUID(), user_id: userId, status: "ACTIVE", account_version: "3", occurred_at: nowIso };
    assert.equal((await invoke(restoreEv, okMeta)).res?.accepted, true);
    assert.equal(await revocation.isUserRevoked(userId), false);
});

test("Multi-instance Messaging account revocation disconnects sockets across replicas and blocks reconnect/REST until restored", { skip: !REDIS_URL }, async (t) => {
    const prefix = `cu:p9rev:${Date.now()}:`;
    const userA = randomUUID();
    const userB = randomUUID();
    const convId = randomUUID();
    const fakeTokA = `tok-a-${randomUUID()}`;
    const fakeTokB = `tok-b-${randomUUID()}`;

    const users = new Map([[fakeTokA, { id: userA, email: "a@test.invalid" }], [fakeTokB, { id: userB, email: "b@test.invalid" }]]);
    const verifyToken = async (tok) => users.has(tok) ? { data: { user: users.get(tok) }, error: null } : { data: { user: null }, error: new Error("bad") };
    let authActiveA = true;
    const checkUserStatus = async (uid) => ({ exists: true, active: uid === userA ? authActiveA : true });

    const sharedStore = createInMemoryMessagingLifecycleStore();
    const serviceStub = {
        async getConversation() { return { id: convId, type: "direct", last_message_seq: 0 }; },
        async verifyConversationAccess() { return true; },
        async listActiveParticipantIds() { return [userA, userB]; },
        async listConversationPeerIds() { return [userB]; },
        async sendMessage({ conversationId, senderId, clientMsgId, body }) {
            return { duplicate: false, message: { id: randomUUID(), conversationId, seq: 1, senderId, clientMsgId, body, createdAt: new Date().toISOString() } };
        },
        async listUserConversations() { return { conversations: [], hasMore: false, nextCursor: null }; },
        async listMessages() { return { messages: [], hasMore: false }; }
    };

    const config = resolveRedisConfig({ MESSAGING_REDIS_ENABLED: "true", MESSAGING_REDIS_URL: REDIS_URL, MESSAGING_REDIS_PREFIX: prefix });
    const spawnInst = async (id) => {
        const redisRuntime = await createMessagingRedisRuntime({ config });
        let sockApi = null;
        const accountRevocation = createMessagingAccountRevocation({
            lifecycleStore: sharedStore,
            statusOf: checkUserStatus,
            redisClient: redisRuntime.cmdClient,
            prefix,
            disconnectUserSockets: async (uid, status) => { sockApi?.revokeUserSessions(uid, status); }
        });
        const app = createApp({
            redisRuntime,
            messagingService: serviceStub,
            authenticateUser: createAuthenticateUser({ verifyToken, checkUserStatus, accountRevocation }),
            checkDbReadiness: async () => ({ ok: true, code: null })
        });
        const httpServer = createServer(app);
        sockApi = createMessagingSocketServer(httpServer, {
            redisRuntime,
            instanceId: id,
            messagingService: serviceStub,
            verifyToken,
            checkUserStatus,
            accountRevocation,
            presenceOfflineGraceMs: 200
        });
        httpServer.listen(0, "127.0.0.1");
        await once(httpServer, "listening");
        let closed = false;
        return {
            url: `http://127.0.0.1:${httpServer.address().port}`,
            accountRevocation,
            redisRuntime,
            ...sockApi,
            async close() {
                if (closed) return;
                closed = true;
                await sockApi.closeSocketServer();
                await new Promise((r) => httpServer.close(() => r()));
                await redisRuntime.close();
            }
        };
    };

    const instA = await spawnInst("rev-a");
    const instB = await spawnInst("rev-b");
    t.after(async () => { await instA.close(); await instB.close(); });

    const connect = (url, tok) => new Promise((res, rej) => {
        const s = ioClient(url, { transports: ["websocket"], auth: { token: tok }, reconnection: false });
        s.once("connect", () => res(s));
        s.once("connect_error", (err) => { s.close(); rej(err); });
    });

    const sA1 = await connect(instA.url, fakeTokA);
    const sA2 = await connect(instB.url, fakeTokA);
    const sB1 = await connect(instB.url, fakeTokB);
    t.after(() => { sA1.close(); sA2.close(); sB1.close(); });

    const expA1 = new Promise((res) => sA1.once("auth:expired", res));
    const expA2 = new Promise((res) => sA2.once("auth:expired", res));
    const discA1 = new Promise((res) => sA1.once("disconnect", res));
    const discA2 = new Promise((res) => sA2.once("disconnect", res));

    // Auth suspends User A -> notify instA only; BOTH instA & instB disconnect A!
    authActiveA = false;
    await instA.accountRevocation.handleEvent({
        event_id: randomUUID(), user_id: userA, status: "SUSPENDED", account_version: 1, occurred_at: new Date().toISOString()
    });
    const [e1, e2] = await Promise.all([expA1, expA2, discA1, discA2]);
    assert.equal(e1.code, "ACCOUNT_INACTIVE");
    assert.equal(e2.code, "ACCOUNT_INACTIVE");
    assert.equal(sB1.connected, true, "Unrelated user B must stay connected");

    // Reconnect and REST access both blocked for suspended A (even if Auth status briefly lags active)
    await assert.rejects(() => connect(instB.url, fakeTokA));
    authActiveA = true;
    assert.equal((await fetch(`${instB.url}/api/messaging/conversations`, { headers: { Authorization: `Bearer ${fakeTokA}` } })).status, 403);
    assert.equal((await fetch(`${instA.url}/api/messaging/conversations`, { headers: { Authorization: `Bearer ${fakeTokA}` } })).status, 403);

    // Strictly newer ACTIVE event + Auth reactivation restores access across ALL replicas (no stale localRevoked)
    await instB.accountRevocation.handleEvent({
        event_id: randomUUID(), user_id: userA, status: "ACTIVE", account_version: 2, occurred_at: new Date().toISOString()
    });
    const sA3 = await connect(instA.url, fakeTokA);
    assert.equal(sA3.connected, true);
    assert.equal((await fetch(`${instA.url}/api/messaging/conversations`, { headers: { Authorization: `Bearer ${fakeTokA}` } })).status, 200);
    sA3.close();
    sB1.close();
    await new Promise((r) => setTimeout(r, 80));

    // Cleanup Redis keys
    const keys = await instB.redisRuntime.cmdClient.keys(`${prefix}*`);
    if (keys.length > 0) await instB.redisRuntime.cmdClient.del(keys);
});
