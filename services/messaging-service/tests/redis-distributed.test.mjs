import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { io as ioClient } from "socket.io-client";

import { createApp } from "../src/app.js";
import {
    resolveRedisConfig,
    createMessagingRedisRuntime,
    checkRedisReadiness
} from "../src/config/redis.js";
import { createMessagingSocketServer } from "../src/socket/socket.server.js";
import { createRedisPresenceTracker } from "../src/socket/redisPresence.js";
import { createRedisTypingTracker } from "../src/socket/redisTyping.js";
import { createRedisSocketRateLimiter, createRedisHttpRateLimiter } from "../src/socket/redisRateLimit.js";
import { AppError } from "../src/utils/errors.js";

const REDIS_URL = process.env.MESSAGING_TEST_REDIS_URL || "";

function makeFakeJwt(sub, expOffsetSec = 3600) {
    const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const p = Buffer.from(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + expOffsetSec })).toString("base64url");
    return `${h}.${p}.sig`;
}

function createSharedMockMessagingService({ users, conversations }) {
    const messagesByConv = new Map();
    const dedupe = new Map(); // `${cid}:${senderId}:${clientMsgId}` -> message
    const seqByConv = new Map();

    const ensureMember = (cid, uid) => {
        const conv = conversations.get(cid);
        if (!conv) throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
        if (!conv.participants.has(uid)) throw new AppError(403, "FORBIDDEN_PARTICIPANT", "Not a conversation participant");
        return conv;
    };

    return {
        async getConversation({ conversationId, userId }) {
            const conv = ensureMember(conversationId, userId);
            return { id: conv.id, type: conv.type, last_message_seq: seqByConv.get(conversationId) || 0 };
        },
        async verifyConversationAccess({ conversationId, userId }) {
            return ensureMember(conversationId, userId);
        },
        async listActiveParticipantIds({ conversationId, actorId }) {
            const conv = ensureMember(conversationId, actorId);
            return [...conv.participants];
        },
        async listConversationPeerIds({ userId }) {
            const peers = new Set();
            for (const conv of conversations.values()) {
                if (!conv.participants.has(userId)) continue;
                for (const p of conv.participants) {
                    if (p !== userId) peers.add(p);
                }
            }
            return [...peers];
        },
        async sendMessage({ conversationId, senderId, clientMsgId, type = "text", body = "" }) {
            ensureMember(conversationId, senderId);
            const dKey = `${conversationId}:${senderId}:${clientMsgId}`;
            if (dedupe.has(dKey)) {
                return { duplicate: true, message: dedupe.get(dKey) };
            }
            const nextSeq = (seqByConv.get(conversationId) || 0) + 1;
            seqByConv.set(conversationId, nextSeq);
            const msg = {
                id: randomUUID(),
                conversationId,
                seq: nextSeq,
                senderId,
                clientMsgId,
                type,
                body,
                createdAt: new Date().toISOString()
            };
            dedupe.set(dKey, msg);
            const list = messagesByConv.get(conversationId) || [];
            list.push(msg);
            messagesByConv.set(conversationId, list);
            return { duplicate: false, message: msg };
        },
        async listMessages({ conversationId, userId, afterSeq = 0 }) {
            ensureMember(conversationId, userId);
            const list = messagesByConv.get(conversationId) || [];
            return {
                messages: list.filter((m) => m.seq > Number(afterSeq)),
                hasMore: false
            };
        },
        async markConversationDelivered({ conversationId, userId, upToSeq }) {
            ensureMember(conversationId, userId);
            return { conversationId, userId, upToSeq: Number(upToSeq || seqByConv.get(conversationId) || 0) };
        },
        async markConversationRead({ conversationId, userId, upToSeq }) {
            ensureMember(conversationId, userId);
            return { conversationId, userId, upToSeq: Number(upToSeq || seqByConv.get(conversationId) || 0), unreadCount: 0 };
        },
        async listConversations() { return []; },
        _users: users
    };
}

function waitEvent(socket, event, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for event: ${event}`)), timeoutMs);
        socket.once(event, (payload) => {
            clearTimeout(timer);
            resolve(payload);
        });
    });
}

function emitAck(socket, event, payload, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ack: ${event}`)), timeoutMs);
        socket.emit(event, payload, (res) => {
            clearTimeout(timer);
            resolve(res);
        });
    });
}

test("resolveRedisConfig stays disabled by default and validates URL and prefix strictly", () => {
    assert.deepEqual(resolveRedisConfig({}), { enabled: false });
    assert.throws(() => resolveRedisConfig({ MESSAGING_REDIS_ENABLED: "true" }));
    assert.throws(() => resolveRedisConfig({ MESSAGING_REDIS_ENABLED: "true", MESSAGING_REDIS_URL: "http://127.0.0.1:6379" }));
    assert.throws(() => resolveRedisConfig({
        MESSAGING_REDIS_ENABLED: "true",
        MESSAGING_REDIS_URL: "redis://127.0.0.1:6379",
        MESSAGING_REDIS_PREFIX: "bad prefix!"
    }));
    const cfg = resolveRedisConfig({
        MESSAGING_REDIS_ENABLED: "true",
        MESSAGING_REDIS_URL: "redis://127.0.0.1:6379/0",
        MESSAGING_REDIS_PREFIX: "cu:test"
    });
    assert.equal(cfg.enabled, true);
    assert.equal(cfg.prefix, "cu:test:");
});

test("Redis outage fails closed on security-critical HTTP/socket limits and reports /ready 503", async (t) => {
    const downRuntime = {
        enabled: true,
        prefix: "cu:outage:",
        cmdClient: {
            isReady: false,
            async eval() { throw new Error("Connection closed"); },
            async ping() { throw new Error("Connection closed"); }
        }
    };

    const app = createApp({
        redisRuntime: downRuntime,
        checkDbReadiness: async () => ({ ok: true, code: null })
    });
    const srv = createServer(app);
    srv.listen(0, "127.0.0.1");
    await once(srv, "listening");
    t.after(() => new Promise((r) => srv.close(r)));
    const base = `http://127.0.0.1:${srv.address().port}`;

    // /health stays 200 (liveness); /ready returns 503 (DB UP, Redis DOWN)
    assert.equal((await fetch(`${base}/health`)).status, 200);
    const readyRes = await fetch(`${base}/ready`);
    assert.equal(readyRes.status, 503);
    const readyJson = await readyRes.json();
    assert.equal(readyJson.database, "UP");
    assert.equal(readyJson.redis, "DOWN");

    // Security-critical HTTP limiter fails closed (503, never silent pass-through)
    const rlRes = await fetch(`${base}/api/messaging/conversations`);
    assert.equal(rlRes.status, 503);
    assert.equal((await rlRes.json()).code, "RATE_LIMIT_UNAVAILABLE");

    // Security-critical socket buckets fail closed; typing degrades safely
    const rl = createRedisSocketRateLimiter({ redisClient: downRuntime.cmdClient, prefix: "cu:outage:" });
    const sendCheck = await rl.consume(randomUUID(), "message:send");
    assert.equal(sendCheck.allowed, false);
    assert.equal(sendCheck.unavailable, true);
    const authCheck = await rl.consume(randomUUID(), "auth:refresh");
    assert.equal(authCheck.allowed, false);
    assert.equal(authCheck.unavailable, true);
    const connectCheck = await rl.consume("ip:127.0.0.1", "ws:connect");
    assert.equal(connectCheck.allowed, false);
    assert.equal(connectCheck.unavailable, true);
    const typingCheck = await rl.consume(randomUUID(), "typing");
    assert.equal(typingCheck.allowed, true);
    assert.equal(typingCheck.degraded, true);

    // Presence and typing degrade safely without crashing
    const presence = createRedisPresenceTracker({ redisClient: downRuntime.cmdClient, prefix: "cu:outage:" });
    t.after(() => presence.clearAllTimers());
    const conn = await presence.trackConnect({ userId: randomUUID(), socketId: "s1" });
    assert.equal(conn.degraded, true);

    const typing = createRedisTypingTracker({ redisClient: downRuntime.cmdClient, prefix: "cu:outage:" });
    t.after(() => typing.clearAllTimers());
    const tRes = await typing.start({ conversationId: randomUUID(), userId: randomUUID() });
    assert.equal(tRes.degraded, true);
    assert.equal(tRes.shouldEmit, false);

    // Recovery: when Redis reports ready + ping OK, /ready returns 200 READY
    downRuntime.cmdClient.isReady = true;
    downRuntime.cmdClient.ping = async () => "PONG";
    const recovered = await fetch(`${base}/ready`);
    assert.equal(recovered.status, 200);
    assert.deepEqual(await recovered.json(), {
        success: true,
        service: "messaging-service",
        status: "READY",
        database: "UP",
        redis: "UP"
    });
});

test("Two-instance distributed Messaging acceptance over live disposable Redis", { skip: !REDIS_URL }, async (t) => {
    const prefix = `cu:p8test:${Date.now()}:`;
    const userA = randomUUID();
    const userB = randomUUID();
    const userC = randomUUID(); // outsider
    const suspendedUser = randomUUID();
    const directConv = randomUUID();
    const groupConv = randomUUID();

    const tokens = new Map([
        [makeFakeJwt(userA), { id: userA, email: "a@test.invalid" }],
        [makeFakeJwt(userB), { id: userB, email: "b@test.invalid" }],
        [makeFakeJwt(userC), { id: userC, email: "c@test.invalid" }],
        [makeFakeJwt(suspendedUser), { id: suspendedUser, email: "s@test.invalid" }]
    ]);
    const tokenFor = (uid) => [...tokens.entries()].find(([, u]) => u.id === uid)[0];

    const verifyToken = async (tok) => {
        const u = tokens.get(tok);
        if (!u) return { data: { user: null }, error: new Error("Invalid token") };
        return { data: { user: u }, error: null };
    };
    const checkUserStatus = async (uid) => ({ exists: true, active: uid !== suspendedUser });

    const conversations = new Map([
        [directConv, { id: directConv, type: "direct", participants: new Set([userA, userB]) }],
        [groupConv, { id: groupConv, type: "group", participants: new Set([userA, userB]) }]
    ]);
    const sharedService = createSharedMockMessagingService({ users: tokens, conversations });

    const config = resolveRedisConfig({
        MESSAGING_REDIS_ENABLED: "true",
        MESSAGING_REDIS_URL: REDIS_URL,
        MESSAGING_REDIS_PREFIX: prefix
    });

    async function spawnInstance(instanceId, rateLimitOverrides = {}) {
        const redisRuntime = await createMessagingRedisRuntime({ config });
        const app = createApp({
            redisRuntime,
            allowedOrigins: ["http://localhost:5173"],
            checkDbReadiness: async () => ({ ok: true, code: null }),
            messagingService: sharedService,
            authenticateUser: async (req, res, next) => {
                const raw = req.headers.authorization?.replace(/^Bearer\s+/i, "");
                const verified = await verifyToken(raw);
                if (verified.error || !verified.data?.user) {
                    return res.status(401).json({ success: false, message: "Unauthorized" });
                }
                req.user = verified.data.user;
                return next();
            }
        });
        const httpServer = createServer(app);
        const socketSrv = createMessagingSocketServer(httpServer, {
            redisRuntime,
            instanceId,
            allowedOrigins: ["http://localhost:5173"],
            messagingService: sharedService,
            verifyToken,
            checkUserStatus,
            presenceOfflineGraceMs: 400,
            presenceConnectionTtlMs: 5_000,
            presenceHeartbeatIntervalMs: 1_000,
            typingExpireMs: 450,
            typingMinEmitIntervalMs: 200,
            rateLimitOptions: {
                limits: {
                    "message:send": { windowMs: 10_000, max: 30, failClosed: true },
                    ...rateLimitOverrides
                }
            }
        });
        httpServer.listen(0, "127.0.0.1");
        await once(httpServer, "listening");
        const url = `http://127.0.0.1:${httpServer.address().port}`;
        let closed = false;
        return {
            url,
            app,
            redisRuntime,
            ...socketSrv,
            async close() {
                if (closed) return;
                closed = true;
                await socketSrv.closeSocketServer();
                await new Promise((r) => httpServer.close(() => r()));
                await redisRuntime.close();
            }
        };
    }

    const instA = await spawnInstance("inst-a");
    const instB = await spawnInstance("inst-b");
    t.after(async () => {
        await instA.close();
        await instB.close();
    });

    // Check /ready reports UP for both DB & Redis
    const readyA = await (await fetch(`${instA.url}/ready`)).json();
    assert.equal(readyA.redis, "UP");
    assert.equal((await checkRedisReadiness(instA.redisRuntime)).ok, true);

    const connectClient = (url, tok) => new Promise((resolve, reject) => {
        const s = ioClient(url, {
            transports: ["websocket"],
            auth: { token: tok },
            reconnection: false
        });
        s.once("connect", () => resolve(s));
        s.once("connect_error", (err) => { s.close(); reject(err); });
    });

    // 11 & 13: Invalid JWT & suspended account rejected over Redis-backed server
    await assert.rejects(() => connectClient(instA.url, "bad-token"));
    await assert.rejects(() => connectClient(instB.url, tokenFor(suspendedUser)));

    // Connect A (device 1) on instA, B on instB
    const sockA1 = await connectClient(instA.url, tokenFor(userA));
    const sockB1 = await connectClient(instB.url, tokenFor(userB));
    const sockC1 = await connectClient(instB.url, tokenFor(userC));
    t.after(() => {
        sockA1.close(); sockB1.close(); sockC1.close();
    });

    // 12: Non-member rejected on conversation:join & message:send
    assert.equal((await emitAck(sockC1, "conversation:join", { conversationId: directConv })).ok, false);
    assert.equal((await emitAck(sockC1, "message:send", { conversationId: groupConv, clientMsgId: randomUUID(), body: "nope" })).ok, false);

    // Join authorized rooms on opposite instances
    const joinA = await emitAck(sockA1, "conversation:join", { conversationId: directConv });
    assert.equal(joinA.ok, true);
    assert.equal((await emitAck(sockA1, "conversation:join", { conversationId: groupConv })).ok, true);
    const joinB = await emitAck(sockB1, "conversation:join", { conversationId: directConv });
    assert.equal(joinB.ok, true);
    assert.ok(joinB.data.onlineUserIds.includes(userA), "Cross-instance presence should report A online");
    assert.equal((await emitAck(sockB1, "conversation:join", { conversationId: groupConv })).ok, true);

    // 1, 2 & 14: Direct message A -> B across instances + duplicate idempotency
    const dmClientId = randomUUID();
    const dmPromise = waitEvent(sockB1, "message:new");
    const dmAck1 = await emitAck(sockA1, "message:send", {
        conversationId: directConv, clientMsgId: dmClientId, type: "text", body: "hello cross-instance DM"
    });
    assert.equal(dmAck1.ok, true);
    assert.equal(dmAck1.duplicate, false);
    const dmRecv = await dmPromise;
    assert.equal(dmRecv.message.id, dmAck1.data.id);
    assert.equal(dmRecv.message.seq, 1);

    // Duplicate retry hitting Instance B returns duplicate=true with exact same ID/seq
    const dmAckDup = await emitAck(sockB1, "message:send", {
        conversationId: directConv, clientMsgId: dmClientId, type: "text", body: "hello cross-instance DM"
    });
    // Note: senderId is userB here, so test same sender retrying via Instance A and Instance A's second device on Instance B!
    const sockA2 = await connectClient(instB.url, tokenFor(userA));
    t.after(() => sockA2.close());
    const dmAckDupA = await emitAck(sockA2, "message:send", {
        conversationId: directConv, clientMsgId: dmClientId, type: "text", body: "hello cross-instance DM"
    });
    assert.equal(dmAckDupA.ok, true);
    assert.equal(dmAckDupA.duplicate, true);
    assert.equal(dmAckDupA.data.id, dmAck1.data.id);
    assert.equal(dmAckDupA.data.seq, 1);
    assert.equal(dmAckDup.ok, true);

    // 3: Group message A -> B across instances
    const grpPromise = waitEvent(sockB1, "message:new");
    const grpAck = await emitAck(sockA1, "message:send", {
        conversationId: groupConv, clientMsgId: randomUUID(), type: "text", body: "hello cross-instance Group"
    });
    assert.equal(grpAck.ok, true);
    const grpRecv = await grpPromise;
    assert.equal(grpRecv.conversationId, groupConv);
    assert.equal(grpRecv.message.body, "hello cross-instance Group");

    // 4: Delivery & read receipts across instances (B -> A)
    const delivPromise = waitEvent(sockA1, "receipt:updated");
    assert.equal((await emitAck(sockB1, "message:delivered", { conversationId: directConv, upToSeq: 1 })).ok, true);
    const delivEv = await delivPromise;
    assert.equal(delivEv.type, "delivered");

    const readPromise = waitEvent(sockA1, "receipt:updated");
    assert.equal((await emitAck(sockB1, "message:read", { conversationId: directConv, upToSeq: 1 })).ok, true);
    const readEv = await readPromise;
    assert.equal(readEv.type, "read");

    // 5: Multi-device presence — A has sockA1 (instA) + sockA2 (instB). Disconnecting sockA1 keeps A ONLINE!
    sockA1.close();
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(await instB.presenceTracker.isOnline(userA), true, "A must stay online while sockA2 lives");
    assert.equal(await instA.presenceTracker.isOnline(userA), true);

    // 6: Cross-instance reconnect within grace + missed-message sync
    const offlineEvents = [];
    sockA2.on("presence:offline", (p) => offlineEvents.push(p));
    sockB1.close();
    await new Promise((r) => setTimeout(r, 100)); // inside 400ms grace
    const sockB2 = await connectClient(instA.url, tokenFor(userB)); // reconnect on opposite instance!
    t.after(() => sockB2.close());
    await new Promise((r) => setTimeout(r, 550)); // wait past grace period
    assert.equal(offlineEvents.filter((e) => e.userId === userB).length, 0, "Reconnect within grace must cancel offline");
    assert.equal(await instB.presenceTracker.isOnline(userB), true);

    // Send while B joins & syncs missed messages
    await emitAck(sockA2, "message:send", { conversationId: groupConv, clientMsgId: randomUUID(), type: "text", body: "missed msg 2" });
    const syncRes = await emitAck(sockB2, "conversation:sync", { conversationId: groupConv, afterSeq: 1 });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.data.messages.length, 1);
    assert.equal(syncRes.data.messages[0].body, "missed msg 2");

    // 7: Cross-instance typing start + automatic TTL expiration
    await emitAck(sockB2, "conversation:join", { conversationId: groupConv });
    await emitAck(sockA2, "conversation:join", { conversationId: groupConv });
    const typingStartP = waitEvent(sockA2, "typing:update");
    assert.equal((await emitAck(sockB2, "typing:start", { conversationId: groupConv })).ok, true);
    const tsEv = await typingStartP;
    assert.equal(tsEv.isTyping, true);
    const typingExpireP = waitEvent(sockA2, "typing:update", 2000);
    const teEv = await typingExpireP;
    assert.equal(teEv.isTyping, false);

    // 15: Instance restart recovery + expired socket pruning
    const ghostUser = randomUUID();
    const ghostHashKey = `${prefix}presence:user:${ghostUser}`;
    await instA.redisRuntime.cmdClient.hSet(ghostHashKey, "dead-sock", `${Date.now() - 1000}:crashed`);
    assert.equal(await instB.presenceTracker.isOnline(ghostUser), false, "Expired socket entry must be pruned automatically");

    // Cleanly close instA — instA removes only its own sockets; B's socket stays intact
    const sockA3 = await connectClient(instA.url, tokenFor(userA));
    await new Promise((r) => setTimeout(r, 100));
    sockA3.close();
    await new Promise((r) => setTimeout(r, 100));
    await instA.close();
    assert.equal(await instB.presenceTracker.getConnectionCount(userA), 1, "Closing instA must preserve sockA2 on instB");

    // 8: Distributed rate limiting shared across two instances (socket + HTTP)
    const instC = await spawnInstance("inst-c", { "message:send": { windowMs: 10_000, max: 3, failClosed: true } });
    const instD = await spawnInstance("inst-d", { "message:send": { windowMs: 10_000, max: 3, failClosed: true } });
    t.after(async () => { await instC.close(); await instD.close(); });

    const rlUser = randomUUID();
    tokens.set(makeFakeJwt(rlUser), { id: rlUser, email: "rl@test.invalid" });
    conversations.get(groupConv).participants.add(rlUser);
    const rlSockC = await connectClient(instC.url, tokenFor(rlUser));
    const rlSockD = await connectClient(instD.url, tokenFor(rlUser));
    t.after(() => { rlSockC.close(); rlSockD.close(); });

    assert.equal((await emitAck(rlSockC, "message:send", { conversationId: groupConv, clientMsgId: randomUUID(), body: "1" })).ok, true);
    assert.equal((await emitAck(rlSockC, "message:send", { conversationId: groupConv, clientMsgId: randomUUID(), body: "2" })).ok, true);
    assert.equal((await emitAck(rlSockD, "message:send", { conversationId: groupConv, clientMsgId: randomUUID(), body: "3" })).ok, true);
    const rlBlocked = await emitAck(rlSockD, "message:send", { conversationId: groupConv, clientMsgId: randomUUID(), body: "4" });
    assert.equal(rlBlocked.ok, false);
    assert.equal(rlBlocked.error.code, "RATE_LIMITED");

    // HTTP distributed rate limiter check
    const httpRl = createRedisHttpRateLimiter({
        redisClient: instC.redisRuntime.cmdClient,
        prefix,
        name: "testhttp",
        windowMs: 10_000,
        max: 2,
        failClosed: true
    });
    const runHttp = async (client) => {
        const mw = createRedisHttpRateLimiter({ redisClient: client, prefix, name: "testhttp", windowMs: 10_000, max: 2, failClosed: true });
        let status = 200;
        await mw({ user: { id: rlUser } }, { setHeader() {}, status(s) { status = s; return { json() {} }; } }, () => {});
        return status;
    };
    assert.equal(typeof httpRl, "function");
    assert.equal(await runHttp(instC.redisRuntime.cmdClient), 200);
    assert.equal(await runHttp(instD.redisRuntime.cmdClient), 200);
    assert.equal(await runHttp(instD.redisRuntime.cmdClient), 429);

    // Close client sockets cleanly before closing Redis connections in t.after hooks.
    rlSockC.close();
    rlSockD.close();
    sockB2.close();
    sockA2.close();
    sockC1.close();
    await new Promise((r) => setTimeout(r, 80));

    // Cleanup test Redis keys
    const keys = await instB.redisRuntime.cmdClient.keys(`${prefix}*`);
    if (keys.length > 0) await instB.redisRuntime.cmdClient.del(keys);
});
