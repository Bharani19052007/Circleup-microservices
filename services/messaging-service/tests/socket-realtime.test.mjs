import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import pg from "pg";
import { io as createSocketClient } from "socket.io-client";

import { createDbPool } from "../src/config/db.js";
import { migrateUp } from "../src/config/migrate.js";
import { createApp } from "../src/app.js";
import { createAuthenticateUser } from "../src/middleware/auth.middleware.js";
import { createMessagingService } from "../src/services/messaging.service.js";
import { createMessagingSocketServer } from "../src/socket/socket.server.js";
import { AppError } from "../src/utils/errors.js";

const ADMIN_URL =
    process.env.MESSAGING_TEST_ADMIN_URL ||
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const TEST_DB_NAME = `circleup_msg_m3_${Date.now()}_${process.pid}`;

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const USER_OUTSIDER = "44444444-4444-4444-8444-444444444444";
const USER_SUSPENDED = "55555555-5555-4555-8555-555555555555";
const GROUP_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const TOKEN_A = "jwt-ws-user-a";
const TOKEN_B = "jwt-ws-user-b";
const TOKEN_C = "jwt-ws-user-c";
const TOKEN_OUTSIDER = "jwt-ws-outsider";
const TOKEN_SUSPENDED = "jwt-ws-suspended";
const TOKEN_EXPIRED = "jwt-ws-expired";
const TOKEN_INVALID = "jwt-ws-invalid";

function makeJwtWithExp(sub, expOffsetSec) {
    const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const nowSec = Math.floor(Date.now() / 1000);
    const p = Buffer.from(
        JSON.stringify({
            sub,
            aud: "authenticated",
            role: "authenticated",
            iat: nowSec - 10,
            exp: nowSec + expOffsetSec
        })
    ).toString("base64url");
    return `${h}.${p}.sig`;
}

const staticTokenUsers = new Map([
    [TOKEN_A, USER_A],
    [TOKEN_B, USER_B],
    [TOKEN_C, USER_C],
    [TOKEN_OUTSIDER, USER_OUTSIDER],
    [TOKEN_SUSPENDED, USER_SUSPENDED]
]);

const groupRoles = new Map([
    [`${GROUP_1}:${USER_A}`, "OWNER"],
    [`${GROUP_1}:${USER_B}`, "MEMBER"]
]);

let adminPool = null;
let dbPool = null;
let dbReachable = false;

function buildTestDbUrl() {
    const u = new URL(ADMIN_URL);
    u.pathname = `/${TEST_DB_NAME}`;
    return u.toString();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function waitForEvent(socket, eventName, timeoutMs = 4000, predicate = null) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off(eventName, listener);
            reject(new Error(`Timed out waiting for event "${eventName}"`));
        }, timeoutMs);

        const listener = (payload) => {
            if (predicate && !predicate(payload)) {
                return;
            }
            clearTimeout(timer);
            socket.off(eventName, listener);
            resolve(payload);
        };

        socket.on(eventName, listener);
    });
}

function emitWithAck(socket, eventName, payload, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                reject(new Error(`Timed out waiting for ack on "${eventName}" after ${timeoutMs}ms`));
            }
        }, timeoutMs);

        socket.emit(eventName, payload, (res) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(res);
            }
        });
    });
}

function connectSocket(baseUrl, options = {}, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
        const socket = createSocketClient(baseUrl, {
            transports: ["websocket"],
            reconnection: false,
            forceNew: true,
            timeout: timeoutMs,
            auth: options.token !== undefined ? { token: options.token } : undefined,
            extraHeaders: options.extraHeaders
        });

        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                cleanup();
                socket.close();
                reject(new Error(`Timed out connecting socket after ${timeoutMs}ms`));
            }
        }, timeoutMs);

        const cleanup = () => {
            clearTimeout(timer);
            socket.off("connect", onConnect);
            socket.off("connect_error", onError);
        };

        const onConnect = () => {
            if (!settled) {
                settled = true;
                cleanup();
                resolve(socket);
            }
        };
        const onError = (err) => {
            if (!settled) {
                settled = true;
                cleanup();
                socket.close();
                reject(err);
            }
        };

        socket.once("connect", onConnect);
        socket.once("connect_error", onError);
    });
}

before(async () => {
    adminPool = new pg.Pool({ connectionString: ADMIN_URL, connectionTimeoutMillis: 2500 });
    try {
        await adminPool.query("SELECT 1");
        dbReachable = true;
    } catch {
        dbReachable = false;
        return;
    }
    await adminPool.query(`CREATE DATABASE "${TEST_DB_NAME}"`);
    dbPool = createDbPool({ connectionString: buildTestDbUrl(), max: 10 });
    await migrateUp(dbPool);
});

after(async () => {
    if (dbPool) await dbPool.end();
    if (adminPool && dbReachable) {
        await adminPool.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [TEST_DB_NAME]
        ).catch(() => {});
        await adminPool.query(`DROP DATABASE IF EXISTS "${TEST_DB_NAME}"`).catch(() => {});
    }
    if (adminPool) await adminPool.end();
});

async function startTestRealtimeServer(overrides = {}) {
    let authDown = false;
    let simulateSendFailure = false;
    const dynamicTokens = new Map();

    const fakeAuthClient = {
        checkUserStatus: async (userId) => {
            if (authDown) {
                throw new AppError(503, "AUTH_UNAVAILABLE", "Auth service unavailable");
            }
            if (userId === USER_SUSPENDED) {
                return { exists: true, active: false };
            }
            return {
                exists: [USER_A, USER_B, USER_C, USER_OUTSIDER].includes(userId),
                active: true
            };
        }
    };

    const verifyToken = async (token) => {
        if (token === TOKEN_EXPIRED) {
            return { data: { user: null }, error: { status: 401, message: "JWT expired" } };
        }
        if (token === TOKEN_INVALID) {
            return { data: { user: null }, error: { status: 401, message: "Invalid JWT" } };
        }
        if (dynamicTokens.has(token)) {
            const entry = dynamicTokens.get(token);
            if (entry.expired) {
                return { data: { user: null }, error: { status: 401, message: "JWT expired" } };
            }
            return { data: { user: { id: entry.userId, email: "dyn@circleup.test" } }, error: null };
        }
        const uid = staticTokenUsers.get(token);
        if (!uid) {
            return { data: { user: null }, error: { status: 401, message: "Unknown token" } };
        }
        return { data: { user: { id: uid, email: "test@circleup.test" } }, error: null };
    };

    const fakeGroupClient = {
        checkMembership: async (groupId, userId, token) => {
            if (token === TOKEN_EXPIRED || token === TOKEN_INVALID) {
                throw new AppError(401, "GROUP_AUTHENTICATION_FAILED", "Invalid JWT");
            }
            const role = groupRoles.get(`${groupId}:${userId}`);
            return role ? { is_member: true, role } : { is_member: false, role: "" };
        }
    };

    const baseService = createMessagingService({
        authClient: fakeAuthClient,
        groupClient: fakeGroupClient,
        db: dbPool
    });

    const wrappedService = {
        ...baseService,
        async sendMessage(args) {
            if (simulateSendFailure) {
                throw new Error("Simulated PostgreSQL serialization failure: secret_host_ip");
            }
            return baseService.sendMessage(args);
        }
    };

    const app = createApp({
        authenticateUser: createAuthenticateUser({
            verifyToken,
            checkUserStatus: fakeAuthClient.checkUserStatus
        }),
        messagingService: wrappedService,
        allowedOrigins: ["http://localhost:5173"]
    });

    const httpServer = createServer(app);
    const socketRuntime = createMessagingSocketServer(httpServer, {
        messagingService: wrappedService,
        verifyToken,
        checkUserStatus: fakeAuthClient.checkUserStatus,
        allowedOrigins: ["http://localhost:5173"],
        presenceOfflineGraceMs: overrides.presenceOfflineGraceMs ?? 0,
        typingExpireMs: overrides.typingExpireMs ?? 250,
        typingMinEmitIntervalMs: overrides.typingMinEmitIntervalMs ?? 0,
        rateLimitOptions: overrides.rateLimitOptions
    });

    httpServer.listen(0, "127.0.0.1");
    await once(httpServer, "listening");
    const { port } = httpServer.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    return {
        baseUrl,
        httpServer,
        socketRuntime,
        dynamicTokens,
        setAuthDown: (val) => {
            authDown = val;
        },
        setSimulateSendFailure: (val) => {
            simulateSendFailure = val;
        },
        async close() {
            await socketRuntime.closeSocketServer();
            if (typeof httpServer.closeAllConnections === "function") {
                httpServer.closeAllConnections();
            }
            if (httpServer.listening) {
                await Promise.race([
                    new Promise((resolve) => httpServer.close(() => resolve())),
                    new Promise((resolve) => setTimeout(resolve, 2000))
                ]);
            }
        }
    };
}

test("Socket.IO handshake enforces JWT, CheckUserStatus, CORS, and token expiry/refresh lifecycle", async (t) => {
    if (!dbReachable) {
        t.skip("PostgreSQL unavailable on 127.0.0.1:54322");
        return;
    }

    const srv = await startTestRealtimeServer();
    try {
        // 1. Missing JWT
        await assert.rejects(
            () => connectSocket(srv.baseUrl),
            (err) => err.message.includes("Access token is required")
        );

        // 2. Invalid JWT
        await assert.rejects(
            () => connectSocket(srv.baseUrl, { token: TOKEN_INVALID }),
            (err) => err.message.includes("Invalid or expired access token")
        );

        // 3. Expired JWT
        await assert.rejects(
            () => connectSocket(srv.baseUrl, { token: TOKEN_EXPIRED }),
            (err) => err.message.includes("Invalid or expired access token")
        );

        // 4. Suspended account rejected via AuthService.CheckUserStatus
        await assert.rejects(
            () => connectSocket(srv.baseUrl, { token: TOKEN_SUSPENDED }),
            (err) => err.message.includes("inactive or suspended")
        );

        // 5. Auth gRPC outage fails closed
        srv.setAuthDown(true);
        await assert.rejects(
            () => connectSocket(srv.baseUrl, { token: TOKEN_A }),
            (err) => err.message.includes("unavailable")
        );
        srv.setAuthDown(false);

        // 6. Disallowed Origin rejected by CORS
        await assert.rejects(
            () => connectSocket(srv.baseUrl, {
                token: TOKEN_A,
                extraHeaders: { origin: "https://evil.example" }
            })
        );

        // 7. Token expiry mid-connection triggers auth:expired & disconnect, and reconnect with fresh token works
        const expiringJwt = makeJwtWithExp(USER_A, 1);
        srv.dynamicTokens.set(expiringJwt, { userId: USER_A, expired: false });

        const sExp = await connectSocket(srv.baseUrl, { token: expiringJwt });
        const expiredEventPromise = waitForEvent(sExp, "auth:expired", 3000);
        const disconnectPromise = waitForEvent(sExp, "disconnect", 3000);

        // Mark token expired server-side so expiry timer disconnect triggers cleanly
        srv.dynamicTokens.set(expiringJwt, { userId: USER_A, expired: true });
        const expiredPayload = await expiredEventPromise;
        await disconnectPromise;
        assert.equal(expiredPayload.code, "TOKEN_EXPIRED");
        sExp.close();

        // Reconnect with fresh token succeeds and can refresh token seamlessly
        const fresh1 = makeJwtWithExp(USER_A, 60);
        const fresh2 = makeJwtWithExp(USER_A, 120);
        srv.dynamicTokens.set(fresh1, { userId: USER_A, expired: false });
        srv.dynamicTokens.set(fresh2, { userId: USER_A, expired: false });

        const sFresh = await connectSocket(srv.baseUrl, { token: fresh1 });
        const refreshAck = await emitWithAck(sFresh, "auth:refresh", { token: fresh2 });
        assert.equal(refreshAck.ok, true);
        sFresh.close();
    } finally {
        await srv.close();
    }
});

test("Socket.IO enforces room auth, 1:1 & group delivery, persist-before-broadcast, idempotency, receipts, and sync", async (t) => {
    if (!dbReachable) {
        t.skip("PostgreSQL unavailable on 127.0.0.1:54322");
        return;
    }

    const srv = await startTestRealtimeServer();
    try {
        // Create 1:1 DM (A <-> B) and Group conversation (GROUP_1: A=OWNER, B=MEMBER, OUTSIDER=non-member)
        const dmRes = await fetch(`${srv.baseUrl}/api/messaging/conversations/direct`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${TOKEN_A}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ recipientUserId: USER_B })
        });
        assert.equal(dmRes.status, 201);
        const dmConvId = (await dmRes.json()).data.id;

        const grpRes = await fetch(`${srv.baseUrl}/api/messaging/conversations/group/${GROUP_1}`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${TOKEN_A}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ title: "Realtime Group" })
        });
        assert.equal(grpRes.status, 201);
        const grpConvId = (await grpRes.json()).data.id;

        const sA1 = await connectSocket(srv.baseUrl, { token: TOKEN_A });
        const sA2 = await connectSocket(srv.baseUrl, { token: TOKEN_A });
        const sB = await connectSocket(srv.baseUrl, { token: TOKEN_B });
        const sOut = await connectSocket(srv.baseUrl, { token: TOKEN_OUTSIDER });

        try {
            // 1. Authorization: Outsider cannot join DM or non-member Group
            const outJoinDm = await emitWithAck(sOut, "conversation:join", { conversationId: dmConvId });
            assert.equal(outJoinDm.ok, false);
            assert.equal(outJoinDm.error.code, "FORBIDDEN_PARTICIPANT");

            const outJoinGrp = await emitWithAck(sOut, "conversation:join", { conversationId: grpConvId });
            assert.equal(outJoinGrp.ok, false);
            assert.equal(outJoinGrp.error.code, "FORBIDDEN_GROUP_ACCESS");

            const outSendDm = await emitWithAck(sOut, "message:send", {
                conversationId: dmConvId,
                clientMsgId: crypto.randomUUID(),
                body: "unauthorized"
            });
            assert.equal(outSendDm.ok, false);
            assert.equal(outSendDm.error.code, "FORBIDDEN_PARTICIPANT");

            // 2. Authorized users join rooms
            const aJoinDm = await emitWithAck(sA1, "conversation:join", { conversationId: dmConvId });
            assert.equal(aJoinDm.ok, true);
            assert.equal(aJoinDm.data.onlineUserIds.includes(USER_B), true);

            const bJoinDm = await emitWithAck(sB, "conversation:join", { conversationId: dmConvId });
            assert.equal(bJoinDm.ok, true);

            const aJoinGrp = await emitWithAck(sA1, "conversation:join", { conversationId: grpConvId });
            assert.equal(aJoinGrp.ok, true);
            const bJoinGrp = await emitWithAck(sB, "conversation:join", { conversationId: grpConvId });
            assert.equal(bJoinGrp.ok, true);

            // 3. Forged senderId rejected cleanly without broadcast
            let outsiderReceived = false;
            sOut.on("message:new", () => { outsiderReceived = true; });
            let bForgedReceived = false;
            const onForgedCheck = () => { bForgedReceived = true; };
            sB.on("message:new", onForgedCheck);

            const forgedAck = await emitWithAck(sA1, "message:send", {
                conversationId: dmConvId,
                senderId: USER_B,
                clientMsgId: crypto.randomUUID(),
                body: "spoofed"
            });
            assert.equal(forgedAck.ok, false);
            assert.equal(forgedAck.error.code, "SENDER_IDENTITY_MISMATCH");
            await sleep(50);
            assert.equal(bForgedReceived, false);
            sB.off("message:new", onForgedCheck);

            // 4. Failed DB transaction emits sanitized message:error and NEVER broadcasts message:new
            srv.setSimulateSendFailure(true);
            let bSawFailedBroadcast = false;
            const onFailCheck = () => { bSawFailedBroadcast = true; };
            sB.on("message:new", onFailCheck);
            const errEvPromise = waitForEvent(sA1, "message:error");
            const failAck = await emitWithAck(sA1, "message:send", {
                conversationId: dmConvId,
                clientMsgId: crypto.randomUUID(),
                body: "will fail db"
            });
            const errEv = await errEvPromise;
            assert.equal(failAck.ok, false);
            assert.equal(failAck.error.code, "INTERNAL_ERROR");
            assert.equal(failAck.error.message.includes("secret_host_ip"), false);
            assert.equal(errEv.code, "INTERNAL_ERROR");
            await sleep(50);
            assert.equal(bSawFailedBroadcast, false);
            sB.off("message:new", onFailCheck);
            srv.setSimulateSendFailure(false);

            // 5. Real-time 1:1 send + multi-device mirror + client_msg_id idempotency
            const cmid1 = crypto.randomUUID();
            const bMsgPromise = waitForEvent(sB, "message:new", 3000, (p) => p.conversationId === dmConvId);
            const a2MsgPromise = waitForEvent(sA2, "message:new", 3000, (p) => p.conversationId === dmConvId);
            const aAckEventPromise = waitForEvent(sA1, "message:ack", 3000, (p) => p.clientMsgId === cmid1);

            const sendRes = await emitWithAck(sA1, "message:send", {
                conversationId: dmConvId,
                clientMsgId: cmid1,
                body: "Hello real-time CircleUp!"
            });
            const [bMsgEv, a2MsgEv, aAckEv] = await Promise.all([bMsgPromise, a2MsgPromise, aAckEventPromise]);
            assert.equal(sendRes.ok, true);
            assert.equal(sendRes.duplicate, false);
            assert.equal(sendRes.data.seq, 1);
            assert.equal(sendRes.data.senderId, USER_A);
            assert.equal(bMsgEv.message.id, sendRes.data.id);
            assert.equal(a2MsgEv.message.id, sendRes.data.id);
            assert.equal(aAckEv.message.id, sendRes.data.id);

            // Duplicate retry returns same message id/seq, duplicate: true, and does not re-broadcast
            let bBroadcastCountOnRetry = 0;
            const retryCounter = () => { bBroadcastCountOnRetry += 1; };
            sB.on("message:new", retryCounter);
            const dupAck = await emitWithAck(sA1, "message:send", {
                conversationId: dmConvId,
                clientMsgId: cmid1,
                body: "Hello real-time CircleUp!"
            });
            await sleep(50);
            sB.off("message:new", retryCounter);
            assert.equal(dupAck.ok, true);
            assert.equal(dupAck.duplicate, true);
            assert.equal(dupAck.data.id, sendRes.data.id);
            assert.equal(dupAck.data.seq, 1);
            assert.equal(bBroadcastCountOnRetry, 0);

            // 6. Group real-time message delivery
            const bGrpMsgPromise = waitForEvent(sB, "message:new", 3000, (p) => p.conversationId === grpConvId);
            const grpSendAck = await emitWithAck(sA1, "message:send", {
                conversationId: grpConvId,
                clientMsgId: crypto.randomUUID(),
                body: "Hello Group Room"
            });
            const bGrpMsg = await bGrpMsgPromise;
            assert.equal(grpSendAck.ok, true);
            assert.equal(bGrpMsg.message.body, "Hello Group Room");
            assert.equal(outsiderReceived, false);

            // 7. Concurrent sends maintain strict monotonic seq
            const concResults = await Promise.all([
                emitWithAck(sA1, "message:send", { conversationId: dmConvId, clientMsgId: crypto.randomUUID(), body: "c1" }),
                emitWithAck(sB, "message:send", { conversationId: dmConvId, clientMsgId: crypto.randomUUID(), body: "c2" }),
                emitWithAck(sA2, "message:send", { conversationId: dmConvId, clientMsgId: crypto.randomUUID(), body: "c3" })
            ]);
            const seqs = concResults.map((r) => r.data.seq).sort((x, y) => x - y);
            assert.deepEqual(seqs, [2, 3, 4]);

            // Verify persistence and exact sender attribution directly in DB
            const dbRows = await dbPool.query(
                `SELECT seq, sender_id, body FROM messaging_service.messages WHERE conversation_id = $1 ORDER BY seq ASC`,
                [dmConvId]
            );
            assert.deepEqual(dbRows.rows.map((r) => Number(r.seq)), [1, 2, 3, 4]);
            const expectedSendersBySeq = new Map([
                [Number(concResults[0].data.seq), USER_A],
                [Number(concResults[1].data.seq), USER_B],
                [Number(concResults[2].data.seq), USER_A]
            ]);
            for (const row of dbRows.rows) {
                const s = Number(row.seq);
                if (expectedSendersBySeq.has(s)) {
                    assert.equal(row.sender_id, expectedSendersBySeq.get(s));
                }
            }

            // 8. Delivery & Read receipts + watermark monotonicity
            // Derive expected pre-receipt watermarks from the actual committed seq values:
            // send_message_tx advances only the sender's own watermark, never a recipient's.
            const bSentSeq = Number(concResults[1].data.seq);
            const preState = await dbPool.query(
                `SELECT last_delivered_seq, last_read_seq FROM messaging_service.user_conversation_state WHERE conversation_id = $1 AND user_id = $2`,
                [dmConvId, USER_B]
            );
            assert.equal(Number(preState.rows[0].last_delivered_seq), bSentSeq);
            assert.equal(Number(preState.rows[0].last_read_seq), bSentSeq);
            const preReceiptMsg4 = await dbPool.query(
                `SELECT COUNT(*)::int AS cnt FROM messaging_service.message_receipts mr INNER JOIN messaging_service.messages m ON m.id = mr.message_id WHERE m.conversation_id = $1 AND m.seq = 4 AND mr.user_id = $2`,
                [dmConvId, USER_B]
            );
            assert.equal(preReceiptMsg4.rows[0].cnt, 0);

            let delivReceiptPromise = null;
            let readReceiptPromise = null;
            if (bSentSeq < 4) {
                delivReceiptPromise = waitForEvent(sA1, "receipt:updated", 3000, (p) => p.type === "delivered");
            }
            const delivAck = await emitWithAck(sB, "message:delivered", { conversationId: dmConvId, upToSeq: 4 });
            assert.equal(delivAck.ok, true);
            assert.equal(delivAck.data.lastDeliveredSeq, 4);
            if (delivReceiptPromise) {
                const delivEv = await delivReceiptPromise;
                assert.equal(delivEv.userId, USER_B);
                assert.equal(delivEv.lastDeliveredSeq, 4);
            }

            if (bSentSeq < 4) {
                readReceiptPromise = waitForEvent(sA1, "receipt:updated", 3000, (p) => p.type === "read");
            }
            const readAck = await emitWithAck(sB, "message:read", { conversationId: dmConvId, upToSeq: 4 });
            assert.equal(readAck.ok, true);
            assert.equal(readAck.data.lastReadSeq, 4);
            assert.equal(readAck.data.unreadCount, 0);
            if (readReceiptPromise) {
                const readEv = await readReceiptPromise;
                assert.equal(readEv.lastReadSeq, 4);
            }

            // Monotonicity: trying to move watermark backwards to seq 1 must keep 4
            const backwardDeliv = await emitWithAck(sB, "message:delivered", { conversationId: dmConvId, upToSeq: 1 });
            const backwardRead = await emitWithAck(sB, "message:read", { conversationId: dmConvId, upToSeq: 1 });
            assert.equal(backwardDeliv.data.lastDeliveredSeq, 4);
            assert.equal(backwardRead.data.lastReadSeq, 4);

            // 9. Reconnection and missed-message sync (afterSeq + cleared_before_seq)
            const syncRes = await emitWithAck(sB, "conversation:sync", { conversationId: dmConvId, afterSeq: 2 });
            assert.equal(syncRes.ok, true);
            assert.deepEqual(syncRes.data.messages.map((m) => m.seq), [3, 4]);

            // Set cleared_before_seq = 3 for USER_B and re-sync from afterSeq: 0 -> should only get seq 4
            await dbPool.query(
                `UPDATE messaging_service.user_conversation_state SET cleared_before_seq = 3 WHERE conversation_id = $1 AND user_id = $2`,
                [dmConvId, USER_B]
            );
            const clearedSync = await emitWithAck(sB, "conversation:sync", { conversationId: dmConvId, afterSeq: 0 });
            assert.equal(clearedSync.ok, true);
            assert.deepEqual(clearedSync.data.messages.map((m) => m.seq), [4]);

            // Always verify recipient receipt:updated broadcast on a deterministic USER_A-sent message,
            // even when USER_B won seq 4 in the concurrent burst above.
            if (bSentSeq === 4) {
                const seq5Recv = waitForEvent(sB, "message:new", 3000, (p) => p.conversationId === dmConvId);
                const seq5Ack = await emitWithAck(sA1, "message:send", {
                    conversationId: dmConvId,
                    clientMsgId: crypto.randomUUID(),
                    body: "deterministic-receipt-check"
                });
                assert.equal(seq5Ack.ok, true);
                assert.equal(Number(seq5Ack.data.seq), 5);
                await seq5Recv;
                const postState = await dbPool.query(
                    `SELECT last_delivered_seq, last_read_seq FROM messaging_service.user_conversation_state WHERE conversation_id = $1 AND user_id = $2`,
                    [dmConvId, USER_B]
                );
                assert.equal(Number(postState.rows[0].last_delivered_seq), 4);
                assert.equal(Number(postState.rows[0].last_read_seq), 4);
                const deliv5P = waitForEvent(sA1, "receipt:updated", 3000, (p) => p.type === "delivered");
                const deliv5 = await emitWithAck(sB, "message:delivered", { conversationId: dmConvId, upToSeq: 5 });
                const deliv5Ev = await deliv5P;
                assert.equal(deliv5.ok, true);
                assert.equal(deliv5.data.lastDeliveredSeq, 5);
                assert.equal(deliv5Ev.userId, USER_B);
                assert.equal(deliv5Ev.lastDeliveredSeq, 5);
                const read5P = waitForEvent(sA1, "receipt:updated", 3000, (p) => p.type === "read");
                const read5 = await emitWithAck(sB, "message:read", { conversationId: dmConvId, upToSeq: 5 });
                const read5Ev = await read5P;
                assert.equal(read5.ok, true);
                assert.equal(read5.data.lastReadSeq, 5);
                assert.equal(read5.data.unreadCount, 0);
                assert.equal(read5Ev.lastReadSeq, 5);
            }

            // Non-participant sync rejected
            const outSync = await emitWithAck(sOut, "conversation:sync", { conversationId: dmConvId, afterSeq: 0 });
            assert.equal(outSync.ok, false);
            assert.equal(outSync.error.code, "FORBIDDEN_PARTICIPANT");
        } finally {
            sA1.close();
            sA2.close();
            sB.close();
            sOut.close();
        }
    } finally {
        await srv.close();
    }
});

test("Socket.IO enforces authorized presence (multi-device, last-disconnect, reconnect), typing auto-expiry, and rate limits", async (t) => {
    if (!dbReachable) {
        t.skip("PostgreSQL unavailable on 127.0.0.1:54322");
        return;
    }

    const srv = await startTestRealtimeServer({
        presenceOfflineGraceMs: 0,
        typingExpireMs: 220,
        typingMinEmitIntervalMs: 0,
        rateLimitOptions: {
            limits: {
                "message:send": { windowMs: 10_000, max: 3 },
                typing: { windowMs: 10_000, max: 20 }
            }
        }
    });

    try {
        // Create fresh DM between A and C; OUTSIDER shares no conversation with A
        const dmRes = await fetch(`${srv.baseUrl}/api/messaging/conversations/direct`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${TOKEN_A}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ recipientUserId: USER_C })
        });
        assert.equal(dmRes.status, 201);
        const dmConvId = (await dmRes.json()).data.id;

        const sC = await connectSocket(srv.baseUrl, { token: TOKEN_C });
        const sOut = await connectSocket(srv.baseUrl, { token: TOKEN_OUTSIDER });

        let outSawPresence = false;
        sOut.on("presence:online", () => { outSawPresence = true; });
        sOut.on("presence:offline", () => { outSawPresence = true; });

        // 1. Multi-device presence: A connects device 1 -> C sees presence:online, OUTSIDER does NOT
        const cOnlinePromise = waitForEvent(sC, "presence:online", 3000, (p) => p.userId === USER_A);
        const sA1 = await connectSocket(srv.baseUrl, { token: TOKEN_A });
        const cOnlineEv = await cOnlinePromise;
        assert.equal(cOnlineEv.status, "online");
        assert.equal(cOnlineEv.lastSeenAt, null); // privacy default

        // Connect A's second device
        const sA2 = await connectSocket(srv.baseUrl, { token: TOKEN_A });

        let cOfflineCount = 0;
        const offlineCounter = (p) => {
            if (p.userId === USER_A) cOfflineCount += 1;
        };
        sC.on("presence:offline", offlineCounter);

        // Disconnect device 1 ONLY -> A must remain online
        sA1.close();
        await sleep(80);
        assert.equal(cOfflineCount, 0);
        assert.equal(srv.socketRuntime.presenceTracker.isOnline(USER_A), true);

        // Disconnect last device (sA2) abruptly -> C receives presence:offline
        const cOfflinePromise = waitForEvent(sC, "presence:offline", 3000, (p) => p.userId === USER_A);
        sA2.io.engine.close();
        const cOfflineEv = await cOfflinePromise;
        assert.equal(cOfflineEv.status, "offline");
        assert.equal(outSawPresence, false);
        sC.off("presence:offline", offlineCounter);

        // Reconnect emits presence:online again
        const cReconnectOnline = waitForEvent(sC, "presence:online", 3000, (p) => p.userId === USER_A);
        const sAReconn = await connectSocket(srv.baseUrl, { token: TOKEN_A });
        await cReconnectOnline;

        // 2. Typing start, stop, unauthorized rejection, automatic expiry, and non-persistence
        assert.equal((await emitWithAck(sAReconn, "conversation:join", { conversationId: dmConvId })).ok, true);
        assert.equal((await emitWithAck(sC, "conversation:join", { conversationId: dmConvId })).ok, true);

        const outTypingDenied = await emitWithAck(sOut, "typing:start", { conversationId: dmConvId });
        assert.equal(outTypingDenied.ok, false);
        assert.equal(outTypingDenied.error.code, "FORBIDDEN_PARTICIPANT");

        const cTypeStart = waitForEvent(sC, "typing:update", 3000, (p) => p.isTyping === true);
        const cTypeAutoStop = waitForEvent(sC, "typing:update", 3000, (p) => p.isTyping === false);
        const tStartAck = await emitWithAck(sAReconn, "typing:start", { conversationId: dmConvId });
        assert.equal(tStartAck.ok, true);
        const startEv = await cTypeStart;
        assert.equal(startEv.userId, USER_A);
        assert.equal("body" in startEv, false);

        // Wait for automatic expiry (~220ms)
        const autoStopEv = await cTypeAutoStop;
        assert.equal(autoStopEv.userId, USER_A);
        assert.equal(autoStopEv.isTyping, false);

        // Explicit typing:stop stops immediately
        const cTypeStart2 = waitForEvent(sC, "typing:update", 3000, (p) => p.isTyping === true);
        await emitWithAck(sAReconn, "typing:start", { conversationId: dmConvId });
        await cTypeStart2;

        const cTypeExplicitStop = waitForEvent(sC, "typing:update", 3000, (p) => p.isTyping === false);
        await emitWithAck(sAReconn, "typing:stop", { conversationId: dmConvId });
        await cTypeExplicitStop;

        // Verify typing was NOT persisted
        const msgCount = await dbPool.query(`SELECT COUNT(*)::int AS cnt FROM messaging_service.messages WHERE conversation_id = $1`, [dmConvId]);
        assert.equal(msgCount.rows[0].cnt, 0);

        // 3. Per-user rate limit on message:send (max 3 in test config)
        for (let i = 0; i < 3; i += 1) {
            const okAck = await emitWithAck(sAReconn, "message:send", {
                conversationId: dmConvId,
                clientMsgId: crypto.randomUUID(),
                body: `burst-${i}`
            });
            assert.equal(okAck.ok, true);
        }
        const limitedAck = await emitWithAck(sAReconn, "message:send", {
            conversationId: dmConvId,
            clientMsgId: crypto.randomUUID(),
            body: "burst-over-limit"
        });
        assert.equal(limitedAck.ok, false);
        assert.equal(limitedAck.error.code, "RATE_LIMITED");

        sAReconn.close();
        sC.close();
        sOut.close();
    } finally {
        await srv.close();
    }
});
