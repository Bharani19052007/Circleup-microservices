import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto, { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { io as ioClient } from "socket.io-client";

import { createDbPool } from "../src/config/db.js";
import { migrateUp } from "../src/config/migrate.js";
import { resolveRedisConfig, createMessagingRedisRuntime } from "../src/config/redis.js";
import { createMessagingService } from "../src/services/messaging.service.js";
import { createApp } from "../src/app.js";
import { createMessagingSocketServer } from "../src/socket/socket.server.js";
import { createAuthenticateUser } from "../src/middleware/auth.middleware.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RLS_003_PATH = path.resolve(__dirname, "../migrations/003_proposed_least_privilege_rls.sql");
const LIFE_004_PATH = path.resolve(__dirname, "../migrations/004_proposed_account_lifecycle.sql");
const REDIS_URL = process.env.MESSAGING_TEST_REDIS_URL || "";
const ADMIN_URL = process.env.MESSAGING_TEST_ADMIN_URL || "";

function makeFakeJwt(sub) {
    const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const p = Buffer.from(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
    return `${h}.${p}.sig`;
}

function buildDbUrl(adminUrl, dbName, user = null, password = null) {
    const u = new URL(adminUrl);
    u.pathname = `/${dbName}`;
    if (user) u.username = user;
    if (password) u.password = password;
    return u.toString();
}

function emitAck(socket, event, payload, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Ack timeout: ${event}`)), timeoutMs);
        socket.emit(event, payload, (res) => { clearTimeout(timer); resolve(res); });
    });
}

function waitEvent(socket, event, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Event timeout: ${event}`)), timeoutMs);
        socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
    });
}

test("Real PostgreSQL 18 (messaging_app + RLS + 001..004) + Redis 7 (noeviction) two-instance E2E", { skip: !REDIS_URL || !ADMIN_URL }, async (t) => {
    const dbName = `cu_msg_real_e2e_${Date.now()}_${process.pid}`;
    const appPw = crypto.randomBytes(16).toString("hex");
    const prefix = `cu:reale2e:${Date.now()}:`;

    const adminPool = new pg.Pool({ connectionString: ADMIN_URL, connectionTimeoutMillis: 3000 });
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
    const ownerPool = createDbPool({ connectionString: buildDbUrl(ADMIN_URL, dbName), max: 4 });
    let appPool = null;
    t.after(async () => {
        if (appPool) await appPool.end();
        await ownerPool.end();
        await adminPool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]).catch(() => {});
        await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}"`).catch(() => {});
        await adminPool.end();
    });

    await ownerPool.query(`
        DO $$
        BEGIN
            BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
            BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
            BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
        END $$;
    `);
    await migrateUp(ownerPool);
    await ownerPool.query(fs.readFileSync(RLS_003_PATH, "utf8"));
    await ownerPool.query(fs.readFileSync(LIFE_004_PATH, "utf8"));
    await ownerPool.query(`ALTER ROLE messaging_app WITH LOGIN PASSWORD '${appPw}'`);
    await ownerPool.query(`GRANT CONNECT ON DATABASE "${dbName}" TO messaging_app`);

    // Verify 004 RPC works cleanly as messaging_app
    appPool = createDbPool({ connectionString: buildDbUrl(ADMIN_URL, dbName, "messaging_app", appPw), max: 6 });
    const roleCheck = (await appPool.query(`SELECT current_user, rolbypassrls FROM pg_roles WHERE rolname = current_user`)).rows[0];
    assert.equal(roleCheck.current_user, "messaging_app");
    assert.equal(roleCheck.rolbypassrls, false);

    const userA = randomUUID();
    const userB = randomUUID();
    const outsider = randomUUID();
    const groupId = randomUUID();
    const tokA = makeFakeJwt(userA);
    const tokB = makeFakeJwt(userB);
    const tokC = makeFakeJwt(outsider);
    const userMap = new Map([[tokA, { id: userA, email: "a@e2e.invalid" }], [tokB, { id: userB, email: "b@e2e.invalid" }], [tokC, { id: outsider, email: "c@e2e.invalid" }]]);

    const verifyToken = async (tok) => userMap.has(tok) ? { data: { user: userMap.get(tok) }, error: null } : { data: { user: null }, error: new Error("invalid") };
    const checkUserStatus = async (uid) => ({ exists: true, active: [userA, userB, outsider].includes(uid) });
    const groupClient = {
        async checkMembership(gid, uid) {
            return { is_member: gid === groupId && (uid === userA || uid === userB), role: uid === userA ? "OWNER" : "MEMBER" };
        }
    };
    const authClient = { checkUserStatus };
    const realService = createMessagingService({ db: appPool, authClient, groupClient });

    const redisConfig = resolveRedisConfig({ MESSAGING_REDIS_ENABLED: "true", MESSAGING_REDIS_URL: REDIS_URL, MESSAGING_REDIS_PREFIX: prefix });
    const spawnInst = async (id, rlOverride = {}, customPrefix = prefix) => {
        const cfg = customPrefix === prefix
            ? redisConfig
            : resolveRedisConfig({ MESSAGING_REDIS_ENABLED: "true", MESSAGING_REDIS_URL: REDIS_URL, MESSAGING_REDIS_PREFIX: customPrefix });
        const redisRuntime = await createMessagingRedisRuntime({ config: cfg });
        const app = createApp({
            redisRuntime,
            messagingService: realService,
            authenticateUser: createAuthenticateUser({ verifyToken, checkUserStatus }),
            checkDbReadiness: async () => { await appPool.query("SELECT 1"); return { ok: true, code: null }; }
        });
        const httpServer = createServer(app);
        const sockApi = createMessagingSocketServer(httpServer, {
            redisRuntime,
            instanceId: id,
            messagingService: realService,
            verifyToken,
            checkUserStatus,
            presenceOfflineGraceMs: 400,
            presenceConnectionTtlMs: 5_000,
            presenceHeartbeatIntervalMs: 1_000,
            rateLimitOptions: { limits: rlOverride }
        });
        httpServer.listen(0, "127.0.0.1");
        await once(httpServer, "listening");
        let closed = false;
        return {
            url: `http://127.0.0.1:${httpServer.address().port}`,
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

    const instA = await spawnInst("real-a");
    const instB = await spawnInst("real-b");
    t.after(async () => { await instA.close(); await instB.close(); });

    // Confirm Redis uses noeviction so rate-limit keys cannot be silently dropped under memory pressure
    const policy = await instA.redisRuntime.cmdClient.configGet("maxmemory-policy");
    assert.equal(policy["maxmemory-policy"], "noeviction");

    // Verify 004 lifecycle RPC executes atomically as messaging_app with stale protection
    const ev1 = randomUUID();
    const lc1 = (await appPool.query(`SELECT messaging_service.record_account_lifecycle_event($1,$2,2,'SUSPENDED',now()) AS res`, [ev1, outsider])).rows[0].res;
    assert.equal(lc1.existed, false);
    const lc2 = (await appPool.query(`SELECT messaging_service.record_account_lifecycle_event($1,$2,1,'ACTIVE',now()) AS res`, [randomUUID(), outsider])).rows[0].res;
    assert.equal(lc2.stale, true);

    // Create real direct + group conversations via REST on instA (persisted via messaging_app + RLS!)
    const dmRes = await fetch(`${instA.url}/api/messaging/conversations/direct`, {
        method: "POST", headers: { Authorization: `Bearer ${tokA}`, "Content-Type": "application/json" },
        body: JSON.stringify({ recipientUserId: userB })
    });
    assert.equal(dmRes.status, 201);
    const dmId = (await dmRes.json()).data.id;

    const grpRes = await fetch(`${instA.url}/api/messaging/conversations/group/${groupId}`, {
        method: "POST", headers: { Authorization: `Bearer ${tokA}` }
    });
    assert.equal(grpRes.status, 201);
    const grpId = (await grpRes.json()).data.id;

    // Outsider C denied real RLS access on both DM and Group (RLS hides rows -> 404 anti-enumeration)
    assert.equal((await fetch(`${instB.url}/api/messaging/conversations/${dmId}/messages`, { headers: { Authorization: `Bearer ${tokC}` } })).status, 404);
    assert.equal((await fetch(`${instB.url}/api/messaging/conversations/${grpId}/messages`, { headers: { Authorization: `Bearer ${tokC}` } })).status, 404);

    // Member B syncs the group conversation via REST (verifies live Group CheckMembership & enrolls B under RLS)
    const grpSyncB = await fetch(`${instB.url}/api/messaging/conversations/group/${groupId}`, {
        method: "POST", headers: { Authorization: `Bearer ${tokB}` }
    });
    assert.ok(grpSyncB.status === 200 || grpSyncB.status === 201);
    assert.equal((await grpSyncB.json()).data.id, grpId);

    // Connect A (2 devices) & B across instA / instB
    const connect = (url, tok) => new Promise((res, rej) => {
        const s = ioClient(url, { transports: ["websocket"], auth: { token: tok }, reconnection: false });
        s.once("connect", () => res(s));
        s.once("connect_error", (err) => { s.close(); rej(err); });
    });
    const sA1 = await connect(instA.url, tokA);
    const sA2 = await connect(instB.url, tokA);
    const sB1 = await connect(instB.url, tokB);
    t.after(() => { sA1.close(); sA2.close(); sB1.close(); });

    assert.equal((await emitAck(sA1, "conversation:join", { conversationId: dmId })).ok, true);
    assert.equal((await emitAck(sB1, "conversation:join", { conversationId: dmId })).ok, true);
    assert.equal((await emitAck(sA1, "conversation:join", { conversationId: grpId })).ok, true);
    assert.equal((await emitAck(sB1, "conversation:join", { conversationId: grpId })).ok, true);

    // Cross-instance direct message + duplicate clientMsgId retry from opposite instance
    const dmClientId = randomUUID();
    const dmEvP = waitEvent(sB1, "message:new");
    const dmAck = await emitAck(sA1, "message:send", { conversationId: dmId, clientMsgId: dmClientId, type: "text", body: "real-pg-dm" });
    assert.equal(dmAck.ok, true);
    assert.equal(dmAck.duplicate, false);
    const dmEv = await dmEvP;
    assert.equal(dmEv.message.seq, 1);

    const dmDup = await emitAck(sA2, "message:send", { conversationId: dmId, clientMsgId: dmClientId, type: "text", body: "real-pg-dm" });
    assert.equal(dmDup.ok, true);
    assert.equal(dmDup.duplicate, true);
    assert.equal(dmDup.data.id, dmAck.data.id);

    // Concurrent group messages across instA & instB -> strictly gapless seq 1..6 via PostgreSQL row lock
    const concurrent = await Promise.all(Array.from({ length: 6 }, (_, i) =>
        emitAck(i % 2 === 0 ? sA1 : sB1, "message:send", {
            conversationId: grpId, clientMsgId: randomUUID(), type: "text", body: `c-${i}`
        })
    ));
    assert.ok(concurrent.every((r) => r.ok && !r.duplicate));
    const seqs = concurrent.map((r) => r.data.seq).sort((a, b) => a - b);
    assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6]);

    // Cross-instance delivery & read receipts persisted to PG
    const delivP = waitEvent(sA1, "receipt:updated");
    assert.equal((await emitAck(sB1, "message:delivered", { conversationId: dmId, upToSeq: 1 })).ok, true);
    assert.equal((await delivP).type, "delivered");
    const readP = waitEvent(sA1, "receipt:updated");
    assert.equal((await emitAck(sB1, "message:read", { conversationId: dmId, upToSeq: 1 })).ok, true);
    assert.equal((await readP).type, "read");

    // Restart instA and verify persisted history + multi-device presence survive!
    sA1.close();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await instB.presenceTracker.isOnline(userA), true);
    await instA.close();
    const instA2 = await spawnInst("real-a-restarted");
    t.after(async () => { await instA2.close(); });
    const histRes = await fetch(`${instA2.url}/api/messaging/conversations/${grpId}/messages`, { headers: { Authorization: `Bearer ${tokB}` } });
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.data.length, 6);

    // Cross-instance reconnect + sync recovery
    sB1.close();
    await new Promise((r) => setTimeout(r, 100));
    const sB2 = await connect(instA2.url, tokB);
    t.after(() => sB2.close());
    const sync = await emitAck(sB2, "conversation:sync", { conversationId: grpId, afterSeq: 3 });
    assert.equal(sync.ok, true);
    assert.deepEqual(sync.data.messages.map((m) => m.seq), [4, 5, 6]);

    // Cleanly close client sockets before Redis teardown
    sB2.close();
    sA2.close();
    await new Promise((r) => setTimeout(r, 80));

    // Shared rate limit check across instR1 & instR2 (fresh prefix isolates from earlier E2E messages)
    const rlPrefix = `${prefix}rl:`;
    const instR1 = await spawnInst("rl-1", { "message:send": { windowMs: 10_000, max: 2, failClosed: true } }, rlPrefix);
    const instR2 = await spawnInst("rl-2", { "message:send": { windowMs: 10_000, max: 2, failClosed: true } }, rlPrefix);
    t.after(async () => { await instR1.close(); await instR2.close(); });
    const rA = await connect(instR1.url, tokA);
    const rB = await connect(instR2.url, tokA);
    assert.equal((await emitAck(rA, "message:send", { conversationId: dmId, clientMsgId: randomUUID(), body: "rl-1" })).ok, true);
    assert.equal((await emitAck(rB, "message:send", { conversationId: dmId, clientMsgId: randomUUID(), body: "rl-2" })).ok, true);
    const blocked = await emitAck(rA, "message:send", { conversationId: dmId, clientMsgId: randomUUID(), body: "rl-3" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, "RATE_LIMITED");
    rA.close();
    rB.close();
    await new Promise((r) => setTimeout(r, 80));

    const keys = await instB.redisRuntime.cmdClient.keys(`${prefix}*`);
    if (keys.length > 0) await instB.redisRuntime.cmdClient.del(keys);
});
