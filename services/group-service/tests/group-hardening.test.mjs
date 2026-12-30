import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";

const actorId = randomUUID();
const groupId = randomUUID();

Object.assign(process.env, {
    SUPABASE_URL: "http://127.0.0.1:1",
    SUPABASE_SECRET_KEY: randomBytes(32).toString("hex"),
    SUPABASE_SCHEMA: "group_service",
    AUTH_SUPABASE_URL: "http://127.0.0.1:1",
    AUTH_SUPABASE_PUBLISHABLE_KEY: randomBytes(32).toString("hex"),
    FRONTEND_ORIGIN: "http://localhost:5173"
});

const { default: app } = await import("../src/app.js");
const { errorHandler } = await import("../src/middleware/error.middleware.js");
const { createGroup, updateGroup } = await import("../src/services/group.service.js");
const { createGroup: createGroupController } = await import("../src/controllers/group.controller.js");
const { createInvitation: createInvitationController } = await import("../src/controllers/invitation.controller.js");
const {
    createInvitation,
    isDuplicatePendingInvitationError
} = await import("../src/services/invitation.service.js");
const { processCleanupJob } = await import("../src/workers/locationCleanup.js");
const { default: supabase } = await import("../src/config/supabase.js");

function makeMockRes() {
    const res = {
        statusCode: 200,
        body: null,
        headersSent: false,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; this.headersSent = true; return this; }
    };
    return res;
}

test("error.middleware handles malformed JSON, 413, 415, headersSent, and sanitized 500s", async (t) => {
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const badJson = await fetch(`${baseUrl}/api/groups`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{invalid-json"
    });
    assert.equal(badJson.status, 400);
    assert.match(badJson.headers.get("content-type") || "", /application\/json/i);
    assert.deepEqual(await badJson.json(), {
        success: false,
        message: "Invalid JSON payload"
    });

    const tooLargeRes = makeMockRes();
    errorHandler({ type: "entity.too.large", status: 413 }, {}, tooLargeRes, () => {});
    assert.equal(tooLargeRes.statusCode, 413);
    assert.deepEqual(tooLargeRes.body, { success: false, message: "Request body too large" });

    const encodingRes = makeMockRes();
    errorHandler({ type: "charset.unsupported", status: 415 }, {}, encodingRes, () => {});
    assert.equal(encodingRes.statusCode, 415);
    assert.deepEqual(encodingRes.body, { success: false, message: "Unsupported request encoding" });

    let nextCalled = false;
    const sentRes = makeMockRes();
    sentRes.headersSent = true;
    errorHandler(new Error("late"), {}, sentRes, () => { nextCalled = true; });
    assert.equal(nextCalled, true);

    const logged = [];
    const origError = console.error;
    console.error = (...args) => logged.push(args);
    try {
        const errRes = makeMockRes();
        const boom = new Error("secret-db-password-leak");
        boom.code = "42P01";
        errorHandler(boom, {}, errRes, () => {});
        assert.equal(errRes.statusCode, 500);
        assert.deepEqual(errRes.body, { success: false, message: "Internal server error" });
        const serialized = JSON.stringify(logged);
        assert.ok(!serialized.includes("secret-db-password-leak"));
    } finally {
        console.error = origError;
    }
});

test("Group name and description validation covers valid, empty, invalid, and boundary values", async (t) => {
    const origRpc = supabase.rpc;
    const origFrom = supabase.from;
    t.after(() => {
        supabase.rpc = origRpc;
        supabase.from = origFrom;
    });

    const captured = [];
    supabase.rpc = async (name, args) => {
        captured.push([name, args]);
        return { data: { id: groupId, name: args.p_name, description: args.p_description }, error: null };
    };
    supabase.from = () => ({
        update(values) { captured.push(["update", values]); return this; },
        eq() { return this; },
        select() { return this; },
        async maybeSingle() { return { data: { id: groupId }, error: null }; }
    });

    for (const validDesc of [undefined, null, "", "   "]) {
        await createGroup("Valid", validDesc, actorId);
        assert.equal(captured.pop()[1].p_description, null);
    }

    await createGroup("Valid", "a".repeat(499), actorId);
    assert.equal(captured.pop()[1].p_description.length, 499);

    await createGroup("Valid", "  " + "a".repeat(500) + "  ", actorId);
    assert.equal(captured.pop()[1].p_description.length, 500);

    await assert.rejects(createGroup("Valid", "a".repeat(501), actorId), { statusCode: 400 });
    for (const badDesc of [123, {}, []]) {
        await assert.rejects(createGroup("Valid", badDesc, actorId), { statusCode: 400 });
    }
    await assert.rejects(createGroup("a".repeat(101), "ok", actorId), { statusCode: 400 });

    await updateGroup(groupId, actorId, { description: "   " });
    assert.equal(captured.pop()[1].description, null);
    await updateGroup(groupId, actorId, { description: null });
    assert.equal(captured.pop()[1].description, null);
    await updateGroup(groupId, actorId, { description: "a".repeat(500) });
    assert.equal(captured.pop()[1].description.length, 500);

    await assert.rejects(updateGroup(groupId, actorId, { description: "a".repeat(501) }), { statusCode: 400 });
    await assert.rejects(updateGroup(groupId, actorId, { description: 42 }), { statusCode: 400 });
    await assert.rejects(updateGroup(groupId, actorId, { name: "a".repeat(101) }), { statusCode: 400 });
});

test("locationCleanup processCleanupJob handles success, transient retry, and unsupported operations", async () => {
    const noopLogger = { log() {}, warn() {}, error() {} };
    const rpcCalls = [];
    const locationCalls = [];

    const makeRpc = (handler) => async (name, args) => {
        rpcCalls.push([name, args]);
        return handler ? handler(name, args) : true;
    };

    const membershipId = randomUUID();
    const doneStatus = await processCleanupJob(
        { id: "j1", lease_token: "l1", operation: "StopMemberLocation", group_id: groupId, user_id: actorId, membership_id: membershipId, attempts: 1 },
        {
            rpc: makeRpc(),
            stopMemberLocation: async (g, u, opts) => { locationCalls.push(["stop", g, u, opts?.membershipId]); return { success: true }; },
            logger: noopLogger
        }
    );
    assert.equal(doneStatus, "done");
    assert.deepEqual(locationCalls[locationCalls.length - 1], ["stop", groupId, actorId, membershipId]);
    assert.deepEqual(rpcCalls.pop(), ["finish_location_cleanup", { p_id: "j1", p_lease: "l1", p_ok: true }]);

    const retryStatus = await processCleanupJob(
        { id: "j2", lease_token: "l2", operation: "DeleteGroupLocationData", group_id: groupId, attempts: 2 },
        {
            rpc: makeRpc(),
            deleteGroupLocationData: async () => { throw Object.assign(new Error("down"), { code: 14 }); },
            logger: noopLogger
        }
    );
    assert.equal(retryStatus, "retry scheduled");
    assert.deepEqual(rpcCalls.pop(), ["finish_location_cleanup", { p_id: "j2", p_lease: "l2", p_ok: false }]);

    const falseResStatus = await processCleanupJob(
        { id: "j3", lease_token: "l3", operation: "StopMemberLocation", group_id: groupId, user_id: actorId, membership_id: membershipId, attempts: 8 },
        {
            rpc: makeRpc(),
            stopMemberLocation: async () => ({ success: false }),
            logger: noopLogger
        }
    );
    assert.equal(falseResStatus, "failed");
    assert.deepEqual(rpcCalls.pop(), ["finish_location_cleanup", { p_id: "j3", p_lease: "l3", p_ok: false }]);

    const missingGenBefore = locationCalls.length;
    const missingGenStatus = await processCleanupJob(
        { id: "j3b", lease_token: "l3b", operation: "StopMemberLocation", group_id: groupId, user_id: actorId, attempts: 1 },
        {
            rpc: makeRpc(),
            stopMemberLocation: async () => { locationCalls.push(["bad"]); return { success: true }; },
            logger: noopLogger
        }
    );
    assert.equal(missingGenStatus, "review");
    assert.equal(locationCalls.length, missingGenBefore);
    assert.deepEqual(rpcCalls.pop(), [
        "review_location_cleanup",
        { p_id: "j3b", p_lease: "l3b", p_reason: "missing_membership_id" }
    ]);

    const invalidGenStatus = await processCleanupJob(
        { id: "j3d", lease_token: "l3d", operation: "StopMemberLocation", group_id: groupId, user_id: actorId, membership_id: "not-a-uuid", attempts: 1 },
        {
            rpc: makeRpc(),
            stopMemberLocation: async () => { locationCalls.push(["bad"]); return { success: true }; },
            logger: noopLogger
        }
    );
    assert.equal(invalidGenStatus, "review");
    assert.equal(locationCalls.length, missingGenBefore);
    assert.deepEqual(rpcCalls.pop(), [
        "review_location_cleanup",
        { p_id: "j3d", p_lease: "l3d", p_reason: "invalid_membership_id" }
    ]);

    const missingGenFallbackStatus = await processCleanupJob(
        { id: "j3c", lease_token: "l3c", operation: "StopMemberLocation", group_id: groupId, user_id: actorId, attempts: 1 },
        {
            rpc: makeRpc(async (name) => {
                if (name === "review_location_cleanup") {
                    throw Object.assign(new Error("missing"), { code: "PGRST202" });
                }
                return true;
            }),
            stopMemberLocation: async () => { locationCalls.push(["bad"]); return { success: true }; },
            logger: noopLogger
        }
    );
    assert.equal(missingGenFallbackStatus, "retry scheduled");
    assert.equal(locationCalls.length, missingGenBefore);

    const beforeLocCount = locationCalls.length;
    const reviewStatus = await processCleanupJob(
        { id: "j4", lease_token: "l4", operation: "FutureUnsupportedOp", group_id: groupId, attempts: 1 },
        {
            rpc: makeRpc(),
            stopMemberLocation: async () => { locationCalls.push(["bad"]); return { success: true }; },
            deleteGroupLocationData: async () => { locationCalls.push(["bad"]); return { success: true }; },
            logger: noopLogger
        }
    );
    assert.equal(reviewStatus, "review");
    assert.equal(locationCalls.length, beforeLocCount);
    assert.deepEqual(rpcCalls.pop(), [
        "review_location_cleanup",
        { p_id: "j4", p_lease: "l4", p_reason: "unsupported_operation" }
    ]);

    const fallbackStatus = await processCleanupJob(
        { id: "j5", lease_token: "l5", operation: "FutureUnsupportedOp", group_id: groupId, attempts: 1 },
        {
            rpc: makeRpc(async (name) => {
                if (name === "review_location_cleanup") {
                    throw Object.assign(new Error("missing"), { code: "PGRST202" });
                }
                return true;
            }),
            stopMemberLocation: async () => { locationCalls.push(["bad"]); return { success: true }; },
            deleteGroupLocationData: async () => { locationCalls.push(["bad"]); return { success: true }; },
            logger: noopLogger
        }
    );
    assert.equal(fallbackStatus, "retry scheduled");
    assert.equal(locationCalls.length, beforeLocCount);

    await assert.rejects(
        processCleanupJob(
            { id: "j6", lease_token: "l6", operation: "FutureUnsupportedOp", group_id: groupId, attempts: 1 },
            {
                rpc: makeRpc(async () => { throw Object.assign(new Error("db down"), { code: "57014" }); }),
                logger: noopLogger
            }
        ),
        { code: "57014" }
    );
});

test("Controllers sanitize internal logs/responses and invitation duplicate matching is resilient", async (t) => {
    const origFrom = supabase.from;
    const origRpc = supabase.rpc;
    const origError = console.error;
    t.after(() => {
        supabase.from = origFrom;
        supabase.rpc = origRpc;
        console.error = origError;
    });

    assert.equal(
        isDuplicatePendingInvitationError({ code: "23505", message: 'duplicate key value violates unique constraint "uq_pending_group_recipient"' }),
        true
    );
    assert.equal(
        isDuplicatePendingInvitationError({ code: "23505", message: "duplicate key value violates unique constraint uq_pending_group_recipient" }),
        true
    );
    assert.equal(
        isDuplicatePendingInvitationError({ code: "23505", constraint: "uq_pending_group_recipient" }),
        true
    );
    assert.equal(
        isDuplicatePendingInvitationError({ code: "23505", details: "index uq_pending_group_recipient conflict" }),
        true
    );
    assert.equal(
        isDuplicatePendingInvitationError({ code: "23505", message: "uq_pending_group_recipient_v2" }),
        false
    );
    assert.equal(
        isDuplicatePendingInvitationError({ code: "23505", constraint: "group_invitations_token_hash_key" }),
        false
    );
    assert.equal(
        isDuplicatePendingInvitationError({ code: "22P02", constraint: "uq_pending_group_recipient" }),
        false
    );

    supabase.from = (table) => ({
        select() { return this; },
        eq() { return this; },
        insert() { return this; },
        async maybeSingle() {
            return table === "groups" ? { data: { id: groupId, owner_id: actorId }, error: null } : { data: null, error: null };
        },
        async single() {
            return { data: null, error: { code: "23505", message: "conflict on uq_pending_group_recipient" } };
        }
    });

    await assert.rejects(
        createInvitation(groupId, { id: actorId, verifiedEmail: "owner@example.com" }, "EMAIL", "member@example.com"),
        { statusCode: 409 }
    );

    const logged = [];
    console.error = (...args) => logged.push(args);

    supabase.rpc = async () => ({
        data: null,
        error: { name: "PostgrestError", code: "57014", message: "sensitive-raw-db-error-text" }
    });
    const gRes = makeMockRes();
    await createGroupController({ body: { name: "Test" }, user: { id: actorId } }, gRes);
    assert.equal(gRes.statusCode, 500);
    assert.deepEqual(gRes.body, { success: false, message: "Internal server error" });

    supabase.from = () => ({
        select() { return this; },
        eq() { return this; },
        async maybeSingle() {
            return { data: null, error: { name: "PostgrestError", code: "08006", message: "sensitive-invite-db-secret" } };
        }
    });
    const iRes = makeMockRes();
    await createInvitationController(
        { params: { groupId }, body: { invite_type: "EMAIL", recipient: "a@example.com" }, user: { id: actorId } },
        iRes
    );
    assert.equal(iRes.statusCode, 500);
    assert.deepEqual(iRes.body, { success: false, message: "Internal server error" });

    const logText = JSON.stringify(logged);
    assert.ok(!logText.includes("sensitive-raw-db-error-text"));
    assert.ok(!logText.includes("sensitive-invite-db-secret"));
});
