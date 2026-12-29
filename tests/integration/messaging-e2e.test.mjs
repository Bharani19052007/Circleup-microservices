import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";

import {
    ENDPOINTS,
    assertNoSensitiveLeak,
    createExpiredJwt,
    httpRequest,
    isIsolatedIntegrationEnabled,
    runInContainer
} from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("../../services/messaging-service/node_modules/@supabase/supabase-js");
const pg = require("../../services/messaging-service/node_modules/pg");
const { io: createSocketClient } = require("../../services/messaging-service/node_modules/socket.io-client");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function connectSocket(token, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
        const socket = createSocketClient(ENDPOINTS.messaging, {
            transports: ["websocket"],
            reconnection: false,
            forceNew: true,
            timeout: timeoutMs,
            auth: { token }
        });

        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                cleanup();
                socket.close();
                reject(new Error(`Socket connect timeout after ${timeoutMs}ms`));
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

function emitWithAck(socket, eventName, payload, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                reject(new Error(`Ack timeout for "${eventName}" after ${timeoutMs}ms`));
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

function waitForEvent(socket, eventName, timeoutMs = 6000, predicate = null) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off(eventName, onEvent);
            reject(new Error(`Timed out waiting for event "${eventName}"`));
        }, timeoutMs);

        const onEvent = (payload) => {
            if (predicate && !predicate(payload)) {
                return;
            }
            clearTimeout(timer);
            socket.off(eventName, onEvent);
            resolve(payload);
        };

        socket.on(eventName, onEvent);
    });
}

test(
    "Milestone 5 Live Two-User E2E: Auth, Group, REST & Socket.IO Messaging, Receipts, Presence, Typing, Sync, Token Refresh, Revocation",
    {
        skip: isIsolatedIntegrationEnabled()
            ? false
            : "BLOCKED: Requires isolated local Supabase configuration (CIRCLEUP_INTEGRATION_ISOLATED=true)"
    },
    async () => {
        const localSupaUrl = process.env.LOCAL_SUPABASE_URL;
        const localSupaServiceKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;
        const localDbUrl = process.env.LOCAL_MESSAGING_DATABASE_URL;

        assert.ok(
            localSupaUrl && (localSupaUrl.startsWith("http://127.0.0.1:") || localSupaUrl.startsWith("http://localhost:")),
            "LOCAL_SUPABASE_URL must point to local isolated Supabase"
        );
        assert.ok(localSupaServiceKey, "LOCAL_SUPABASE_SERVICE_ROLE_KEY is required");
        assert.ok(localDbUrl, "LOCAL_MESSAGING_DATABASE_URL is required");

        // 1. Verify container Supabase URL isolation BEFORE creating any users
        const [authEnv, groupEnv, msgEnv] = await Promise.all([
            runInContainer("auth-user-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL }));`),
            runInContainer("group-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL, authUrl: process.env.AUTH_SUPABASE_URL }));`),
            runInContainer("messaging-service", `console.log("__RESULT__:" + JSON.stringify({ authUrl: process.env.AUTH_SUPABASE_URL }));`)
        ]);

        assert.equal(authEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(groupEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(groupEnv.authUrl, "http://supabase_kong_circleup:8000");
        assert.equal(msgEnv.authUrl, "http://supabase_kong_circleup:8000");

        const adminSupabase = createClient(localSupaUrl, localSupaServiceKey, {
            auth: { persistSession: false, autoRefreshToken: false }
        });
        const dbPool = new pg.Pool({ connectionString: localDbUrl, connectionTimeoutMillis: 5000 });

        const baselineRes = await dbPool.query(`
            SELECT
                (SELECT count(*)::int FROM auth.users) AS auth_users,
                (SELECT count(*)::int FROM public.profiles) AS profiles,
                (SELECT count(*)::int FROM public.groups) AS pub_groups,
                (SELECT count(*)::int FROM group_service.groups) AS grp_svc_groups,
                (SELECT count(*)::int FROM messaging_service.conversations) AS msg_convs
        `);
        const baseline = baselineRes.rows[0];

        const suffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
        const password = `M5Test!${crypto.randomBytes(12).toString("hex")}9z`;
        const emailA = `circleup-m5-a-${suffix}@example.com`;
        const emailB = `circleup-m5-b-${suffix}@example.com`;

        const createdUserIds = [];
        const createdGroupIds = [];
        const createdConversationIds = [];
        const socketsToClose = [];

        let tokenA = null;
        let refreshA = null;
        let userAId = null;
        let tokenB = null;
        let userBId = null;

        try {
            // 2. Register and log in disposable Users A and B through Auth Service REST API
            const regA = await httpRequest(`${ENDPOINTS.auth}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailA, password }
            });
            assert.equal(regA.status, 201, `User A registration failed: status=${regA.status}`);
            if (regA.json?.data?.user?.id) {
                createdUserIds.push(regA.json.data.user.id);
            }

            const loginA = await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailA, password }
            });
            assert.equal(loginA.status, 200, "User A login failed");
            tokenA = loginA.json?.data?.session?.access_token;
            refreshA = loginA.json?.data?.session?.refresh_token;
            userAId = loginA.json?.data?.user?.id;
            assert.ok(tokenA && refreshA && userAId);
            if (!createdUserIds.includes(userAId)) createdUserIds.push(userAId);

            const regB = await httpRequest(`${ENDPOINTS.auth}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailB, password }
            });
            assert.equal(regB.status, 201, `User B registration failed: status=${regB.status}`);
            if (regB.json?.data?.user?.id) {
                createdUserIds.push(regB.json.data.user.id);
            }

            const loginB = await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailB, password }
            });
            assert.equal(loginB.status, 200, "User B login failed");
            tokenB = loginB.json?.data?.session?.access_token;
            userBId = loginB.json?.data?.user?.id;
            assert.ok(tokenB && userBId);
            if (!createdUserIds.includes(userBId)) createdUserIds.push(userBId);

            // Verify Auth GET /me for both users
            const [meA, meB] = await Promise.all([
                httpRequest(`${ENDPOINTS.auth}/api/auth/me`, { headers: { Authorization: `Bearer ${tokenA}` } }),
                httpRequest(`${ENDPOINTS.auth}/api/auth/me`, { headers: { Authorization: `Bearer ${tokenB}` } })
            ]);
            assert.equal(meA.status, 200);
            assert.equal(meB.status, 200);
            assert.equal(meA.json?.data?.id, userAId);
            assert.equal(meB.json?.data?.id, userBId);

            // 3. Create 1:1 direct conversation A <-> B via REST
            const createDm = await httpRequest(`${ENDPOINTS.messaging}/api/messaging/conversations/direct`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenA}`
                },
                body: { recipientUserId: userBId }
            });
            assert.equal(createDm.status, 201);
            const dmConvId = createDm.json?.data?.id;
            assert.ok(dmConvId);
            createdConversationIds.push(dmConvId);

            // 4. Multi-device presence & Socket.IO authenticated handshakes
            const sB1 = await connectSocket(tokenB);
            socketsToClose.push(sB1);

            const bSeesAOnline = waitForEvent(sB1, "presence:online", 6000, (p) => p.userId === userAId);
            const sA1 = await connectSocket(tokenA);
            socketsToClose.push(sA1);
            const onlineEv = await bSeesAOnline;
            assert.equal(onlineEv.status, "online");

            // Connect A's second device
            const sA2 = await connectSocket(tokenA);
            socketsToClose.push(sA2);

            let bSawOfflineCount = 0;
            const onOffline = (p) => {
                if (p.userId === userAId) bSawOfflineCount += 1;
            };
            sB1.on("presence:offline", onOffline);

            // Close only sA1 -> A stays online (sA2 remains connected)
            sA1.close();
            await sleep(400);
            assert.equal(bSawOfflineCount, 0);

            // Close last device sA2 -> after ~5s grace window, B sees presence:offline
            const bSeesAOffline = waitForEvent(sB1, "presence:offline", 9000, (p) => p.userId === userAId);
            sA2.close();
            const offlineEv = await bSeesAOffline;
            assert.equal(offlineEv.status, "offline");
            sB1.off("presence:offline", onOffline);

            // Reconnect A cleanly
            const bSeesAReconnect = waitForEvent(sB1, "presence:online", 6000, (p) => p.userId === userAId);
            const sA = await connectSocket(tokenA);
            socketsToClose.push(sA);
            await bSeesAReconnect;

            // Both join DM room
            assert.equal((await emitWithAck(sA, "conversation:join", { conversationId: dmConvId })).ok, true);
            assert.equal((await emitWithAck(sB1, "conversation:join", { conversationId: dmConvId })).ok, true);

            // 5. Typing indicators
            const bTypingStart = waitForEvent(sB1, "typing:update", 4000, (p) => p.conversationId === dmConvId && p.isTyping === true);
            await emitWithAck(sA, "typing:start", { conversationId: dmConvId });
            assert.equal((await bTypingStart).userId, userAId);

            const bTypingStop = waitForEvent(sB1, "typing:update", 4000, (p) => p.conversationId === dmConvId && p.isTyping === false);
            await emitWithAck(sA, "typing:stop", { conversationId: dmConvId });
            assert.equal((await bTypingStop).userId, userAId);

            // 6. Real-time send, DB persistence, ack, and clientMsgId idempotency
            const cmid1 = crypto.randomUUID();
            const bRecv1 = waitForEvent(sB1, "message:new", 6000, (p) => p.conversationId === dmConvId && p.message?.clientMsgId === cmid1);
            const aAck1 = waitForEvent(sA, "message:ack", 6000, (p) => p.clientMsgId === cmid1);

            const send1 = await emitWithAck(sA, "message:send", {
                conversationId: dmConvId,
                clientMsgId: cmid1,
                body: "Hello User B from live M5 E2E"
            });
            const [bEv1, aAckEv1] = await Promise.all([bRecv1, aAck1]);
            assert.equal(send1.ok, true);
            assert.equal(send1.duplicate, false);
            assert.equal(send1.data.seq, 1);
            assert.equal(bEv1.message.id, send1.data.id);
            assert.equal(aAckEv1.message.id, send1.data.id);

            // Verify PostgreSQL persistence directly
            const dbMsg1 = await dbPool.query(
                `SELECT id, seq, sender_id, body FROM messaging_service.messages WHERE conversation_id = $1 ORDER BY seq ASC`,
                [dmConvId]
            );
            assert.equal(dbMsg1.rows.length, 1);
            assert.equal(dbMsg1.rows[0].id, send1.data.id);

            // Duplicate retry returns duplicate: true with identical row and zero extra DB rows/broadcasts
            let dupBroadcastCount = 0;
            const onDupCheck = (p) => {
                if (p.conversationId === dmConvId && p.message?.clientMsgId === cmid1) dupBroadcastCount += 1;
            };
            sB1.on("message:new", onDupCheck);
            const dupSend1 = await emitWithAck(sA, "message:send", {
                conversationId: dmConvId,
                clientMsgId: cmid1,
                body: "Hello User B from live M5 E2E"
            });
            await sleep(250);
            sB1.off("message:new", onDupCheck);
            assert.equal(dupSend1.ok, true);
            assert.equal(dupSend1.duplicate, true);
            assert.equal(dupSend1.data.id, send1.data.id);
            assert.equal(dupBroadcastCount, 0);

            // Bidirectional reply from User B over REST -> delivered to User A over Socket.IO? Or Socket.IO bidirectional:
            const cmid2 = crypto.randomUUID();
            const aRecv2 = waitForEvent(sA, "message:new", 6000, (p) => p.conversationId === dmConvId && p.message?.clientMsgId === cmid2);
            const send2 = await emitWithAck(sB1, "message:send", {
                conversationId: dmConvId,
                clientMsgId: cmid2,
                body: "Reply from User B"
            });
            const aEv2 = await aRecv2;
            assert.equal(send2.ok, true);
            assert.equal(send2.data.seq, 2);
            assert.equal(aEv2.message.id, send2.data.id);

            // REST history verification
            const restHist = await httpRequest(`${ENDPOINTS.messaging}/api/messaging/conversations/${dmConvId}/messages`, {
                headers: { Authorization: `Bearer ${tokenB}` }
            });
            assert.equal(restHist.status, 200);
            assert.deepEqual(restHist.json?.data?.map((m) => m.seq), [1, 2]);

            // 7. Delivery & Read receipts + watermarks
            const aDelivEvPromise = waitForEvent(sA, "receipt:updated", 6000, (p) => p.conversationId === dmConvId && p.type === "delivered");
            const delivAck = await emitWithAck(sB1, "message:delivered", { conversationId: dmConvId, upToSeq: 2 });
            assert.equal(delivAck.ok, true);
            assert.equal((await aDelivEvPromise).lastDeliveredSeq, 2);

            const aReadEvPromise = waitForEvent(sA, "receipt:updated", 6000, (p) => p.conversationId === dmConvId && p.type === "read");
            const readAck = await emitWithAck(sB1, "message:read", { conversationId: dmConvId, upToSeq: 2 });
            assert.equal(readAck.ok, true);
            assert.equal(readAck.data.unreadCount, 0);
            assert.equal((await aReadEvPromise).lastReadSeq, 2);

            // 8. Disconnection, reconnection, and missed-message sync
            sB1.close();
            await sleep(200);

            const send3 = await emitWithAck(sA, "message:send", {
                conversationId: dmConvId,
                clientMsgId: crypto.randomUUID(),
                body: "Missed message seq 3"
            });
            const send4 = await emitWithAck(sA, "message:send", {
                conversationId: dmConvId,
                clientMsgId: crypto.randomUUID(),
                body: "Missed message seq 4"
            });
            assert.equal(send3.data.seq, 3);
            assert.equal(send4.data.seq, 4);

            const sB2 = await connectSocket(tokenB);
            socketsToClose.push(sB2);
            assert.equal((await emitWithAck(sB2, "conversation:join", { conversationId: dmConvId })).ok, true);
            const syncRes = await emitWithAck(sB2, "conversation:sync", { conversationId: dmConvId, afterSeq: 2 });
            assert.equal(syncRes.ok, true);
            assert.deepEqual(syncRes.data.messages.map((m) => m.seq), [3, 4]);

            // 9. Group creation, unauthorized rejection, member join, messaging, and mid-session revocation
            const createGrp = await httpRequest(`${ENDPOINTS.group}/api/groups`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenA}`
                },
                body: { name: `M5-Group-${suffix}`, description: "Live E2E messaging group" }
            });
            assert.equal(createGrp.status, 201);
            const groupId = createGrp.json?.data?.id;
            assert.ok(groupId);
            createdGroupIds.push(groupId);

            // Non-member User B cannot open or join group conversation
            const unauthGroupConv = await httpRequest(`${ENDPOINTS.messaging}/api/messaging/conversations/group/${groupId}`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenB}`
                },
                body: { title: "Unauthorized" }
            });
            assert.equal(unauthGroupConv.status, 403);

            const createGrpConv = await httpRequest(`${ENDPOINTS.messaging}/api/messaging/conversations/group/${groupId}`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenA}`
                },
                body: { title: `M5-Group-${suffix}` }
            });
            assert.equal(createGrpConv.status, 201);
            const groupConvId = createGrpConv.json?.data?.id;
            assert.ok(groupConvId);
            createdConversationIds.push(groupConvId);

            const unauthJoin = await emitWithAck(sB2, "conversation:join", { conversationId: groupConvId });
            assert.equal(unauthJoin.ok, false);
            assert.equal(unauthJoin.error.code, "FORBIDDEN_GROUP_ACCESS");

            // User A invites User B via single-use link, User B joins
            const createInvite = await httpRequest(`${ENDPOINTS.group}/api/groups/${groupId}/invitations`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenA}`
                },
                body: { invite_type: "LINK" }
            });
            assert.equal(createInvite.status, 201);
            const inviteLink = createInvite.json?.data?.invitation_link;
            assert.ok(inviteLink);
            const inviteToken = new URL(inviteLink).searchParams.get("token");
            assert.ok(inviteToken);

            const joinGrp = await httpRequest(`${ENDPOINTS.group}/api/invitations/join`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenB}`
                },
                body: { token: inviteToken }
            });
            assert.equal(joinGrp.status, 200);

            // Both join group conversation & exchange message
            assert.equal((await emitWithAck(sA, "conversation:join", { conversationId: groupConvId })).ok, true);
            assert.equal((await emitWithAck(sB2, "conversation:join", { conversationId: groupConvId })).ok, true);

            const bGrpRecv = waitForEvent(sB2, "message:new", 6000, (p) => p.conversationId === groupConvId);
            const grpSend1 = await emitWithAck(sA, "message:send", {
                conversationId: groupConvId,
                clientMsgId: crypto.randomUUID(),
                body: "Hello live group members"
            });
            assert.equal(grpSend1.ok, true);
            assert.equal((await bGrpRecv).message.id, grpSend1.data.id);

            // Mid-session membership revocation while sB2 stays connected
            const removeMember = await httpRequest(`${ENDPOINTS.group}/api/groups/${groupId}/members/${userBId}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${tokenA}` }
            });
            assert.equal(removeMember.status, 200);

            // Existing connected socket sB2 immediately loses access and is evicted from conv room
            const revokedSend = await emitWithAck(sB2, "message:send", {
                conversationId: groupConvId,
                clientMsgId: crypto.randomUUID(),
                body: "Should fail after removal"
            });
            assert.equal(revokedSend.ok, false);
            assert.equal(revokedSend.error.code, "FORBIDDEN_GROUP_ACCESS");

            const revokedSync = await emitWithAck(sB2, "conversation:sync", { conversationId: groupConvId, afterSeq: 0 });
            assert.equal(revokedSync.ok, false);
            assert.equal(revokedSync.error.code, "FORBIDDEN_GROUP_ACCESS");

            let bReceivedAfterRevoke = false;
            const onAfterRevoke = (p) => {
                if (p.conversationId === groupConvId) bReceivedAfterRevoke = true;
            };
            sB2.on("message:new", onAfterRevoke);
            const grpSendAfterRevoke = await emitWithAck(sA, "message:send", {
                conversationId: groupConvId,
                clientMsgId: crypto.randomUUID(),
                body: "After removal only owner sees this"
            });
            await sleep(300);
            sB2.off("message:new", onAfterRevoke);
            assert.equal(grpSendAfterRevoke.ok, true);
            assert.equal(bReceivedAfterRevoke, false);

            // 10. Expired JWT rejection, token refresh + auth:refresh, and logout revocation
            await assert.rejects(() => connectSocket(createExpiredJwt()), /Invalid or expired access token/);

            const refreshRes = await httpRequest(`${ENDPOINTS.auth}/api/auth/refresh`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { refresh_token: refreshA }
            });
            assert.equal(refreshRes.status, 200);
            const freshTokenA = refreshRes.json?.data?.session?.access_token;
            assert.ok(freshTokenA);
            assertNoSensitiveLeak(JSON.stringify({ ok: true })); // smoke check helper

            const authRefreshAck = await emitWithAck(sA, "auth:refresh", { token: freshTokenA });
            assert.equal(authRefreshAck.ok, true);
            tokenA = freshTokenA;

            const postRefreshSend = await emitWithAck(sA, "message:send", {
                conversationId: dmConvId,
                clientMsgId: crypto.randomUUID(),
                body: "Sent with refreshed JWT"
            });
            assert.equal(postRefreshSend.ok, true);

            // Logout invalidates the current access token across Auth, Messaging REST, and new Socket handshakes
            const logoutRes = await httpRequest(`${ENDPOINTS.auth}/api/auth/logout`, {
                method: "POST",
                headers: { Authorization: `Bearer ${tokenA}` }
            });
            assert.equal(logoutRes.status, 200);

            const meAfterLogout = await httpRequest(`${ENDPOINTS.auth}/api/auth/me`, {
                headers: { Authorization: `Bearer ${tokenA}` }
            });
            assert.equal(meAfterLogout.status, 401);

            const msgAfterLogout = await httpRequest(`${ENDPOINTS.messaging}/api/messaging/conversations`, {
                headers: { Authorization: `Bearer ${tokenA}` }
            });
            assert.equal(msgAfterLogout.status, 401);

            await assert.rejects(() => connectSocket(tokenA), /Invalid or expired access token/);
        } finally {
            for (const s of socketsToClose) {
                try {
                    s.close();
                } catch {
                    // Ignore close errors
                }
            }

            // Verified ownership cleanup of ONLY test-created rows/users
            for (const cid of createdConversationIds) {
                await dbPool.query(`DELETE FROM messaging_service.conversations WHERE id = $1`, [cid]).catch(() => {});
            }
            for (const gid of createdGroupIds) {
                await dbPool.query(`DELETE FROM group_service.groups WHERE id = $1`, [gid]).catch(() => {});
                await dbPool.query(`DELETE FROM group_service.location_cleanup_outbox WHERE group_id = $1`, [gid]).catch(() => {});
            }
            for (const uid of createdUserIds) {
                const { data: uData } = await adminSupabase.auth.admin.getUserById(uid).catch(() => ({ data: null }));
                if (uData?.user?.email && uData.user.email.startsWith("circleup-m5-")) {
                    await adminSupabase.auth.admin.deleteUser(uid).catch(() => {});
                }
            }

            const afterRes = await dbPool.query(`
                SELECT
                    (SELECT count(*)::int FROM auth.users) AS auth_users,
                    (SELECT count(*)::int FROM public.profiles) AS profiles,
                    (SELECT count(*)::int FROM public.groups) AS pub_groups,
                    (SELECT count(*)::int FROM group_service.groups) AS grp_svc_groups,
                    (SELECT count(*)::int FROM messaging_service.conversations) AS msg_convs
            `);
            await dbPool.end();

            assert.deepEqual(afterRes.rows[0], baseline, "Pre-existing database rows must remain unchanged after cleanup");
        }
    }
);
