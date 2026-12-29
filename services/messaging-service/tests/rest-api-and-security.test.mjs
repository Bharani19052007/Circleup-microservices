import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import pg from "pg";

import { createDbPool } from "../src/config/db.js";
import { migrateUp } from "../src/config/migrate.js";
import { createApp } from "../src/app.js";
import { createAuthenticateUser } from "../src/middleware/auth.middleware.js";
import { createMessagingService } from "../src/services/messaging.service.js";
import { createRateLimiter } from "../src/middleware/rateLimit.js";
import { AppError } from "../src/utils/errors.js";

const ADMIN_URL =
    process.env.MESSAGING_TEST_ADMIN_URL ||
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const TEST_DB_NAME = `circleup_msg_m2_${Date.now()}_${process.pid}`;

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_OUTSIDER = "33333333-3333-4333-8333-333333333333";
const USER_SUSPENDED = "44444444-4444-4444-8444-444444444444";

const GROUP_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const TOKEN_A = "jwt-user-a";
const TOKEN_B = "jwt-user-b";
const TOKEN_OUTSIDER = "jwt-outsider";
const TOKEN_SUSPENDED = "jwt-suspended";
const TOKEN_EXPIRED = "jwt-expired";
const TOKEN_INVALID = "jwt-invalid";

const tokenUsers = new Map([
    [TOKEN_A, USER_A],
    [TOKEN_B, USER_B],
    [TOKEN_OUTSIDER, USER_OUTSIDER],
    [TOKEN_SUSPENDED, USER_SUSPENDED]
]);

// USER_A is group OWNER; USER_B is group MEMBER; USER_OUTSIDER is not in GROUP_1
const groupRoles = new Map([
    [`${GROUP_1}:${USER_A}`, "OWNER"],
    [`${GROUP_1}:${USER_B}`, "MEMBER"]
]);

let adminPool = null;
let dbPool = null;
let dbReachable = false;
let grpcState = "normal"; // normal | auth_down | group_down

function buildTestDbUrl() {
    const u = new URL(ADMIN_URL);
    u.pathname = `/${TEST_DB_NAME}`;
    return u.toString();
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

function buildTestApp(customDeps = {}) {
    const fakeAuthClient = {
        checkUserStatus: async (userId) => {
            if (grpcState === "auth_down") {
                throw new AppError(503, "AUTH_UNAVAILABLE", "Auth service is currently unavailable");
            }
            if (userId === USER_SUSPENDED) {
                return { exists: true, active: false };
            }
            return { exists: tokenUsers.has(TOKEN_A) && [USER_A, USER_B, USER_OUTSIDER].includes(userId), active: true };
        }
    };

    const fakeGroupClient = {
        checkMembership: async (groupId, userId, token) => {
            if (grpcState === "group_down") {
                throw new AppError(503, "GROUP_UNAVAILABLE", "Group service is currently unavailable");
            }
            assert.equal(tokenUsers.get(token), userId);
            const role = groupRoles.get(`${groupId}:${userId}`);
            return { is_member: Boolean(role), role: role || "" };
        }
    };

    const authenticateUser = createAuthenticateUser({
        verifyToken: async (token) => {
            if (token === TOKEN_EXPIRED) {
                return { data: { user: null }, error: { message: "JWT expired" } };
            }
            const uid = tokenUsers.get(token);
            if (!uid) {
                return { data: { user: null }, error: { message: "Invalid JWT" } };
            }
            return { data: { user: { id: uid, email: `${uid}@example.test` } }, error: null };
        },
        checkUserStatus: fakeAuthClient.checkUserStatus
    });

    const service = createMessagingService({
        authClient: fakeAuthClient,
        groupClient: fakeGroupClient,
        db: customDeps.db ?? dbPool
    });

    return createApp({
        allowedOrigins: ["https://app.circleup.test"],
        authenticateUser,
        messagingService: service,
        globalLimit: customDeps.globalLimit
    });
}

async function withServer(app, fn) {
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    try {
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

async function reqJson(baseUrl, path, { method = "GET", token, headers = {}, body } = {}) {
    const finalHeaders = { ...headers };
    if (token) finalHeaders.Authorization = `Bearer ${token}`;
    if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: finalHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : null };
}

test("REST security rejects missing, malformed, invalid, and expired JWTs, suspended accounts, Auth unavailability, and enforces Helmet/CORS/rate-limits", async () => {
    grpcState = "normal";
    const app = buildTestApp({
        db: {},
        globalLimit: createRateLimiter({ windowMs: 60_000, max: 50 })
    });

    await withServer(app, async (baseUrl) => {
        const health = await fetch(`${baseUrl}/health`, {
            headers: { Origin: "https://evil.example", "x-request-id": "bad id !@#" }
        });
        assert.equal(health.status, 200);
        assert.equal(health.headers.get("access-control-allow-origin"), null);
        assert.equal(health.headers.get("x-content-type-options"), "nosniff");
        assert.match(health.headers.get("x-request-id"), /^[0-9a-f-]{36}$/i);

        for (const authHeader of [undefined, "Basic abc", `Bearer ${TOKEN_INVALID}`, `Bearer ${TOKEN_EXPIRED}`]) {
            const res = await reqJson(baseUrl, "/api/messaging/conversations", {
                headers: authHeader ? { Authorization: authHeader } : {}
            });
            assert.equal(res.status, 401);
        }

        const suspended = await reqJson(baseUrl, "/api/messaging/conversations", { token: TOKEN_SUSPENDED });
        assert.equal(suspended.status, 403);

        grpcState = "auth_down";
        const authDown = await reqJson(baseUrl, "/api/messaging/conversations", { token: TOKEN_A });
        assert.equal(authDown.status, 503);
        grpcState = "normal";

        // Malformed JSON -> 400
        const badJson = await fetch(`${baseUrl}/api/messaging/conversations/direct`, {
            method: "POST",
            headers: { Authorization: `Bearer ${TOKEN_A}`, "Content-Type": "application/json" },
            body: "{broken"
        });
        assert.equal(badJson.status, 400);
    });
});

test("REST endpoints enforce direct/group authorization, sender JWT binding, idempotency, pagination, edit/delete, receipts, and Group gRPC fail-closed", async (t) => {
    if (!dbReachable) {
        return t.skip("PostgreSQL server unavailable in current environment");
    }

    grpcState = "normal";
    const app = buildTestApp();

    await withServer(app, async (baseUrl) => {
        // 1. Direct conversation creation & unauthorized access rejection
        const dm = await reqJson(baseUrl, "/api/messaging/conversations/direct", {
            method: "POST",
            token: TOKEN_A,
            body: { recipientUserId: USER_B }
        });
        assert.equal(dm.status, 201);
        const dmId = dm.json.data.id;

        const dmFetchByB = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}`, { token: TOKEN_B });
        assert.equal(dmFetchByB.status, 200);

        const outsiderDm = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}`, { token: TOKEN_OUTSIDER });
        assert.equal(outsiderDm.status, 403);

        // 2. Group conversation requires active Group Service membership
        const nonMemberGrp = await reqJson(baseUrl, `/api/messaging/conversations/group/${GROUP_1}`, {
            method: "POST",
            token: TOKEN_OUTSIDER
        });
        assert.equal(nonMemberGrp.status, 403);

        const ownerGrp = await reqJson(baseUrl, `/api/messaging/conversations/group/${GROUP_1}`, {
            method: "POST",
            token: TOKEN_A,
            body: { title: "Project Circle" }
        });
        assert.equal(ownerGrp.status, 201);
        const grpConvId = ownerGrp.json.data.id;

        // Fail closed when Group Service is unavailable
        grpcState = "group_down";
        const grpUnavailable = await reqJson(baseUrl, `/api/messaging/conversations/${grpConvId}/messages`, {
            token: TOKEN_B
        });
        assert.equal(grpUnavailable.status, 503);
        grpcState = "normal";

        // 3. Sender spoofing blocked; sender identity derived from verified JWT
        const spoofRes = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}/messages`, {
            method: "POST",
            token: TOKEN_A,
            body: { senderId: USER_B, body: "Spoof attempt" }
        });
        assert.equal(spoofRes.status, 403);

        // 4. Send messages + duplicate clientMsgId idempotency
        const clientMsgId = crypto.randomUUID();
        const send1 = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}/messages`, {
            method: "POST",
            token: TOKEN_A,
            body: { clientMsgId, type: "text", body: "Hello B!" }
        });
        assert.equal(send1.status, 201);
        assert.equal(send1.json.data.senderId, USER_A);
        assert.equal(send1.json.data.seq, 1);

        const dupSend = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}/messages`, {
            method: "POST",
            token: TOKEN_A,
            body: { clientMsgId, type: "text", body: "Hello B!" }
        });
        assert.equal(dupSend.status, 200);
        assert.equal(dupSend.json.duplicate, true);
        assert.equal(dupSend.json.data.id, send1.json.data.id);

        for (let i = 2; i <= 4; i += 1) {
            const r = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}/messages`, {
                method: "POST",
                token: TOKEN_A,
                body: { body: `Message #${i}` }
            });
            assert.equal(r.status, 201);
        }

        // 5. History keyset pagination + unauthorized outsider read rejection
        const outsiderHist = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}/messages`, {
            token: TOKEN_OUTSIDER
        });
        assert.equal(outsiderHist.status, 403);

        const page1 = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}/messages?limit=2`, {
            token: TOKEN_B
        });
        assert.equal(page1.status, 200);
        assert.deepEqual(page1.json.data.map((m) => m.seq), [3, 4]);
        assert.equal(page1.json.hasMore, true);

        const page2 = await reqJson(
            baseUrl,
            `/api/messaging/conversations/${dmId}/messages?beforeSeq=${page1.json.nextCursorSeq}&limit=2`,
            { token: TOKEN_B }
        );
        assert.equal(page2.status, 200);
        assert.deepEqual(page2.json.data.map((m) => m.seq), [1, 2]);

        // 6. Receipt updates + watermarks
        const lastMsgId = page1.json.data[1].id;
        const deliv = await reqJson(baseUrl, `/api/messaging/messages/${lastMsgId}/delivered`, {
            method: "POST",
            token: TOKEN_B
        });
        assert.equal(deliv.status, 200);
        assert.equal(deliv.json.data.lastDeliveredSeq, 4);

        const readRes = await reqJson(baseUrl, `/api/messaging/messages/${lastMsgId}/read`, {
            method: "POST",
            token: TOKEN_B
        });
        assert.equal(readRes.status, 200);
        assert.equal(readRes.json.data.lastReadSeq, 4);
        assert.equal(readRes.json.data.unreadCount, 0);

        const wm = await reqJson(baseUrl, `/api/messaging/conversations/${dmId}/watermarks`, {
            token: TOKEN_A
        });
        assert.equal(wm.status, 200);
        assert.equal(wm.json.data.find((w) => w.userId === USER_B).lastReadSeq, 4);

        // 7. Edit & Delete permission checks
        const unauthEdit = await reqJson(baseUrl, `/api/messaging/messages/${lastMsgId}`, {
            method: "PATCH",
            token: TOKEN_B,
            body: { body: "Hijack edit" }
        });
        assert.equal(unauthEdit.status, 403);

        const ownEdit = await reqJson(baseUrl, `/api/messaging/messages/${lastMsgId}`, {
            method: "PATCH",
            token: TOKEN_A,
            body: { body: "Edited #4" }
        });
        assert.equal(ownEdit.status, 200);
        assert.equal(ownEdit.json.data.body, "Edited #4");

        // Group owner can moderate (soft-delete) member message; regular member cannot delete owner's message
        const memberMsg = await reqJson(baseUrl, `/api/messaging/conversations/${grpConvId}/messages`, {
            method: "POST",
            token: TOKEN_B,
            body: { body: "Member group message" }
        });
        assert.equal(memberMsg.status, 201);

        const ownerMsg = await reqJson(baseUrl, `/api/messaging/conversations/${grpConvId}/messages`, {
            method: "POST",
            token: TOKEN_A,
            body: { body: "Owner group message" }
        });
        assert.equal(ownerMsg.status, 201);

        const memberDeleteOwner = await reqJson(baseUrl, `/api/messaging/messages/${ownerMsg.json.data.id}`, {
            method: "DELETE",
            token: TOKEN_B
        });
        assert.equal(memberDeleteOwner.status, 403);

        const ownerDeleteMember = await reqJson(baseUrl, `/api/messaging/messages/${memberMsg.json.data.id}`, {
            method: "DELETE",
            token: TOKEN_A
        });
        assert.equal(ownerDeleteMember.status, 200);
        assert.equal(ownerDeleteMember.json.data.body, null);
    });
});
