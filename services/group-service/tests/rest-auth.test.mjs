import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";

const actorId = randomUUID();
const spoofedId = randomUUID();
const groupId = randomUUID();
const invitationId = randomUUID();
const validToken = "valid.jwt.token";
const outageToken = "outage.jwt.token";

test("Group REST routes enforce JWT auth, actor identity, and input validation", async (t) => {
    Object.assign(process.env, {
        SUPABASE_URL: "http://127.0.0.1:1",
        SUPABASE_SECRET_KEY: randomBytes(32).toString("hex"),
        SUPABASE_SCHEMA: "group_service",
        AUTH_SUPABASE_URL: "http://127.0.0.1:1",
        AUTH_SUPABASE_PUBLISHABLE_KEY: randomBytes(32).toString("hex"),
        FRONTEND_ORIGIN: "http://localhost:5173"
    });

    const { default: app } = await import("../src/app.js");
    const { default: supabaseAuth } = await import("../src/config/supabaseAuth.js");
    const { default: supabase } = await import("../src/config/supabase.js");

    const origGetUser = supabaseAuth.auth.getUser;
    const origRpc = supabase.rpc;
    const origFrom = supabase.from;
    t.after(() => {
        supabaseAuth.auth.getUser = origGetUser;
        supabase.rpc = origRpc;
        supabase.from = origFrom;
    });

    const rpcCalls = [];
    supabaseAuth.auth.getUser = async (token) => {
        if (token === validToken) {
            return {
                data: {
                    user: {
                        id: actorId,
                        email: "actor@example.com",
                        email_confirmed_at: "2026-01-01T00:00:00Z"
                    }
                },
                error: null
            };
        }
        if (token === outageToken) {
            return { data: null, error: { name: "AuthRetryableFetchError", status: 503 } };
        }
        return { data: null, error: { status: 401, code: "bad_jwt" } };
    };

    supabase.rpc = async (name, args) => {
        rpcCalls.push([name, args]);
        if (name === "create_group") {
            return { data: { id: groupId, name: args.p_name, owner_id: args.p_owner_id }, error: null };
        }
        if (name === "remove_group_member") {
            return { data: { group_id: args.p_group_id, removed_user_id: args.p_target_user_id }, error: null };
        }
        if (name === "leave_group") {
            return { data: { group_id: args.p_group_id, user_id: args.p_user_id }, error: null };
        }
        if (name === "set_group_storage_limit") {
            return { data: null, error: { code: "P0001", message: "ADMIN_REQUIRED" } };
        }
        return { data: null, error: { code: "P0001", message: "GROUP_OWNER_REQUIRED" } };
    };

    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const call = (method, path, { token, body, authHeader } = {}) => {
        const headers = { "content-type": "application/json" };
        if (authHeader !== undefined) {
            headers.authorization = authHeader;
        } else if (token !== undefined) {
            headers.authorization = `Bearer ${token}`;
        }
        return fetch(baseUrl + path, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
    };

    await t.test("Public health, root, and 404 endpoints respond with JSON", async () => {
        const health = await call("GET", "/health");
        assert.equal(health.status, 200);
        const root = await call("GET", "/");
        assert.equal(root.status, 200);
        const missing = await call("GET", "/api/does-not-exist");
        assert.equal(missing.status, 404);
        assert.equal((await missing.json()).success, false);
    });

    const protectedEndpoints = [
        ["POST", "/api/groups"],
        ["GET", "/api/groups"],
        ["GET", `/api/groups/${groupId}/members`],
        ["DELETE", `/api/groups/${groupId}/members/${spoofedId}`],
        ["DELETE", `/api/groups/${groupId}/leave`],
        ["POST", `/api/groups/${groupId}/invitations`],
        ["GET", `/api/groups/${groupId}/invitations`],
        ["GET", `/api/groups/${groupId}`],
        ["PATCH", `/api/groups/${groupId}`],
        ["DELETE", `/api/groups/${groupId}`],
        ["PATCH", `/api/groups/${groupId}/transfer-ownership`],
        ["GET", `/api/groups/${groupId}/storage`],
        ["PATCH", `/api/groups/${groupId}/storage`],
        ["GET", "/api/invitations"],
        ["POST", "/api/invitations/join"],
        ["POST", `/api/invitations/${invitationId}/accept`],
        ["POST", `/api/invitations/${invitationId}/decline`],
        ["PATCH", `/api/invitations/${invitationId}/revoke`]
    ];

    await t.test("All 18 protected endpoints reject missing/malformed/invalid JWT with 401 and outage with 503", async () => {
        for (const [method, path] of protectedEndpoints) {
            const noAuth = await call(method, path);
            assert.equal(noAuth.status, 401, `${method} ${path} should require auth`);

            const badScheme = await call(method, path, { authHeader: `Token ${validToken}` });
            assert.equal(badScheme.status, 401, `${method} ${path} should reject non-Bearer`);

            const invalidJwt = await call(method, path, { token: "invalid.token" });
            assert.equal(invalidJwt.status, 401, `${method} ${path} should reject invalid JWT`);
        }

        const commaAuth = await call("GET", "/api/groups", { authHeader: `Bearer ${validToken},extra` });
        assert.equal(commaAuth.status, 401);

        const spaceAuth = await call("GET", "/api/groups", { authHeader: `Bearer ${validToken} extra` });
        assert.equal(spaceAuth.status, 401);

        const outage = await call("GET", "/api/groups", { token: outageToken });
        assert.equal(outage.status, 503);
    });

    await t.test("Actor identity comes strictly from verified JWT and body spoofing is ignored or rejected", async () => {
        const createRes = await call("POST", "/api/groups", {
            token: validToken,
            body: { name: "Test Group", owner_id: spoofedId }
        });
        assert.equal(createRes.status, 201);
        const [rpcName, rpcArgs] = rpcCalls.pop();
        assert.equal(rpcName, "create_group");
        assert.equal(rpcArgs.p_owner_id, actorId);

        const removeRes = await call("DELETE", `/api/groups/${groupId}/members/${spoofedId}`, {
            token: validToken,
            body: { actor_id: spoofedId }
        });
        assert.equal(removeRes.status, 200);
        const [, removeArgs] = rpcCalls.pop();
        assert.equal(removeArgs.p_actor_id, actorId);

        const leaveRes = await call("DELETE", `/api/groups/${groupId}/leave`, {
            token: validToken,
            body: { user_id: spoofedId }
        });
        assert.equal(leaveRes.status, 200);
        const [, leaveArgs] = rpcCalls.pop();
        assert.equal(leaveArgs.p_user_id, actorId);

        const spoofUpdate = await call("PATCH", `/api/groups/${groupId}`, {
            token: validToken,
            body: { name: "Renamed", owner_id: spoofedId }
        });
        assert.equal(spoofUpdate.status, 400);
    });

    await t.test("Group settings validate inputs and enforce 403 for owner/admin errors", async () => {
        const badLimit = await call("PATCH", `/api/groups/${groupId}/storage`, {
            token: validToken,
            body: { limit_bytes: -1 }
        });
        assert.equal(badLimit.status, 400);

        const nonAdmin = await call("PATCH", `/api/groups/${groupId}/storage`, {
            token: validToken,
            body: { limit_bytes: 1024 }
        });
        assert.equal(nonAdmin.status, 403);

        const nonOwner = await call("PATCH", `/api/groups/${groupId}/transfer-ownership`, {
            token: validToken,
            body: { new_owner_id: spoofedId }
        });
        assert.equal(nonOwner.status, 403);
    });
});
