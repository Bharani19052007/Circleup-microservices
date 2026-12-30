import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import grpc from "@grpc/grpc-js";

import {
    authorizeLifecycleCaller,
    validateLifecycleEvent,
    createLifecycleHandler,
    createInMemoryLifecycleStore
} from "../src/calls/lifecycle.js";
import { processCleanupJob } from "../src/workers/locationCleanup.js";
import requestId from "../src/middleware/requestId.js";

test("authorizeLifecycleCaller enforces auth-user-service identity and distinct 64-hex key", () => {
    const authKey = randomBytes(32).toString("hex");
    const makeMeta = (entries) => {
        const m = new grpc.Metadata();
        for (const [k, v] of Object.entries(entries)) m.set(k, v);
        return m;
    };

    const ok = authorizeLifecycleCaller(
        { metadata: makeMeta({ "x-service-name": "auth-user-service", "x-service-key": authKey }) },
        authKey
    );
    assert.equal(ok.service, "auth-user-service");

    assert.throws(
        () => authorizeLifecycleCaller({ metadata: makeMeta({ "x-service-name": "media-service", "x-service-key": authKey }) }, authKey),
        { code: "UNAUTHENTICATED" }
    );
    assert.throws(
        () => authorizeLifecycleCaller({ metadata: makeMeta({ "x-service-name": "auth-user-service", "x-service-key": "0".repeat(64) }) }, authKey),
        { code: "UNAUTHENTICATED" }
    );
    const dup = new grpc.Metadata();
    dup.add("x-service-name", "auth-user-service");
    dup.add("x-service-key", authKey);
    dup.add("x-service-key", authKey);
    assert.throws(() => authorizeLifecycleCaller({ metadata: dup }, authKey), { code: "UNAUTHENTICATED" });
});

test("Lifecycle handler enforces durability, idempotency, monotonic ordering, fail-closed Auth, and eviction retry", async () => {
    const userId = randomUUID();
    const store = createInMemoryLifecycleStore();
    let authStatus = { exists: true, active: false };
    let authDown = false;
    let evictFails = false;
    const evictions = [];

    const handler = createLifecycleHandler({
        lifecycleStore: store,
        statusOf: async () => {
            if (authDown) throw new Error("auth offline");
            return authStatus;
        },
        evictUserCalls: async (uid, status) => {
            if (evictFails) throw new Error("livekit offline");
            evictions.push({ uid, status });
        }
    });

    // Rejects malformed payloads
    assert.throws(() => validateLifecycleEvent({ event_id: "bad", user_id: userId, status: "SUSPENDED", account_version: 1, occurred_at: new Date().toISOString() }), { code: "INVALID_ARGUMENT" });
    assert.throws(() => validateLifecycleEvent({ event_id: randomUUID(), user_id: userId, status: "BOGUS", account_version: 1, occurred_at: new Date().toISOString() }), { code: "INVALID_ARGUMENT" });
    assert.throws(() => validateLifecycleEvent({ event_id: randomUUID(), user_id: userId, status: "SUSPENDED", account_version: 0, occurred_at: new Date().toISOString() }), { code: "INVALID_ARGUMENT" });

    // 1. Auth outage keeps event PENDING and refuses ack
    const ev1 = { event_id: randomUUID(), user_id: userId, status: "SUSPENDED", account_version: 2, occurred_at: new Date().toISOString() };
    authDown = true;
    await assert.rejects(() => handler.handleEvent(ev1), { code: "UNAVAILABLE" });
    assert.equal(evictions.length, 0);
    assert.equal((await store.listPending()).length, 1);

    // 2. Duplicate retry of PENDING event resumes eviction (never short-circuits!)
    authDown = false;
    evictFails = true;
    await assert.rejects(() => handler.handleEvent(ev1), { code: "UNAVAILABLE" });
    assert.equal((await store.listPending()).length, 1);

    // 3. Background drain succeeds and transitions PENDING -> COMPLETED
    evictFails = false;
    const drained = await handler.drainPendingLifecycleEvents();
    assert.deepEqual(drained, { completed: 1, deferred: 0 });
    assert.equal(evictions.length, 1);
    assert.equal((await store.listPending()).length, 0);

    // 4. Duplicate COMPLETED returns duplicate=true without double-evicting
    const dupRes = await handler.handleEvent(ev1);
    assert.deepEqual(dupRes, { accepted: true, duplicate: true, stale: false });
    assert.equal(evictions.length, 1);

    // 5. Stale version (< 2) returns stale=true and does not downgrade state
    const staleEv = { event_id: randomUUID(), user_id: userId, status: "ACTIVE", account_version: 1, occurred_at: new Date().toISOString() };
    const staleRes = await handler.handleEvent(staleEv);
    assert.equal(staleRes.stale, true);
    assert.equal((await store.getState(userId)).last_version, 2);
    assert.equal((await store.getState(userId)).last_status, "SUSPENDED");

    // 6. Newer DELETED event evicts again cleanly
    const delEv = { event_id: randomUUID(), user_id: userId, status: "DELETED", account_version: 3, occurred_at: new Date().toISOString() };
    const delRes = await handler.handleEvent(delEv);
    assert.deepEqual(delRes, { accepted: true, duplicate: false, stale: false });
    assert.equal(evictions.length, 2);
    assert.equal(evictions[1].status, "DELETED");
});

test("requestId middleware redacts synthetic canary access_token query strings from logs", () => {
    const canary = `CANARY_LK_${randomBytes(12).toString("hex")}`;
    const logs = [];
    const origLog = console.log;
    console.log = (...args) => logs.push(args.join(" "));
    try {
        let finishCb = null;
        const req = {
            method: "GET",
            path: "/api/groups/test/calls/active",
            originalUrl: `/api/groups/test/calls/active?access_token=${canary}`,
            headers: { "x-request-id": `bad\r\n${canary}` }
        };
        const res = {
            statusCode: 200,
            setHeader() {},
            on(ev, cb) { if (ev === "finish") finishCb = cb; }
        };
        requestId(req, res, () => {});
        finishCb();
        const combined = logs.join("\n");
        assert.ok(!combined.includes(canary), "Canary token leaked into Group requestId logs");
        assert.ok(!combined.includes("access_token"), "Query parameter leaked into Group requestId logs");
    } finally {
        console.log = origLog;
    }
});


test("Phase 9.4: DELETED removes MEMBER rows, protects OWNER, ignores ACTIVE/SUSPENDED/stale, retries partial failure", async () => {
    const memberUser = randomUUID();
    const ownerAndMemberUser = randomUUID();
    const otherUser = randomUUID();
    const grp1 = randomUUID();
    const grp2 = randomUUID();

    const memberships = [
        { id: randomUUID(), group_id: grp1, user_id: memberUser, role: "MEMBER" },
        { id: randomUUID(), group_id: grp1, user_id: ownerAndMemberUser, role: "MEMBER" },
        { id: randomUUID(), group_id: grp2, user_id: ownerAndMemberUser, role: "OWNER" },
        { id: randomUUID(), group_id: grp1, user_id: otherUser, role: "MEMBER" }
    ];

    let failedOnce = false;
    const store = createInMemoryLifecycleStore({
        memberships,
        failCleanupOnce: () => {
            if (!failedOnce) { failedOnce = true; return true; }
            return false;
        }
    });
    const evictions = [];
    const handler = createLifecycleHandler({
        lifecycleStore: store,
        statusOf: async () => ({ exists: false, active: false }),
        evictUserCalls: async (uid, status) => { evictions.push({ uid, status }); }
    });

    // ACTIVE and SUSPENDED never delete memberships
    await handler.handleEvent({ event_id: randomUUID(), user_id: memberUser, status: "ACTIVE", account_version: 1, occurred_at: new Date().toISOString() });
    await handler.handleEvent({ event_id: randomUUID(), user_id: memberUser, status: "SUSPENDED", account_version: 2, occurred_at: new Date().toISOString() });
    assert.equal(memberships.length, 4);

    // Stale DELETED event (< v2) is ignored and never touches memberships
    const staleDel = await handler.handleEvent({ event_id: randomUUID(), user_id: memberUser, status: "DELETED", account_version: 1, occurred_at: new Date().toISOString() });
    assert.equal(staleDel.stale, true);
    assert.equal(memberships.some((m) => m.user_id === memberUser), true);

    // First DELETED attempt hits transient cleanup failure -> stays PENDING, refuses ack
    const delMemberEv = { event_id: randomUUID(), user_id: memberUser, status: "DELETED", account_version: 3, occurred_at: new Date().toISOString() };
    await assert.rejects(() => handler.handleEvent(delMemberEv), { code: "UNAVAILABLE" });
    assert.equal((await store.listPending()).length, 1);
    assert.equal(memberships.some((m) => m.user_id === memberUser), true);

    // Retry via drainPendingLifecycleEvents completes cleanup
    const drained = await handler.drainPendingLifecycleEvents();
    assert.deepEqual(drained, { completed: 1, deferred: 0 });
    assert.equal(memberships.some((m) => m.user_id === memberUser), false);

    // Duplicate COMPLETED event does not re-evict or alter unrelated rows
    const evCountBefore = evictions.length;
    const dup = await handler.handleEvent(delMemberEv);
    assert.deepEqual(dup, { accepted: true, duplicate: true, stale: false });
    assert.equal(evictions.length, evCountBefore);

    // Mixed OWNER + MEMBER user: removes MEMBER row, protects OWNER row (REVIEW_REQUIRED)
    const delMixedEv = { event_id: randomUUID(), user_id: ownerAndMemberUser, status: "DELETED", account_version: 1, occurred_at: new Date().toISOString() };
    const mixedRes = await handler.handleEvent(delMixedEv);
    assert.deepEqual(mixedRes, { accepted: true, duplicate: false, stale: false });
    assert.equal(memberships.some((m) => m.group_id === grp1 && m.user_id === ownerAndMemberUser), false);
    assert.equal(memberships.some((m) => m.group_id === grp2 && m.user_id === ownerAndMemberUser && m.role === "OWNER"), true);
    assert.equal(memberships.some((m) => m.group_id === grp1 && m.user_id === otherUser), true);

    const dump = store._dump();
    const mixedRow = dump.events.find((e) => e.event_id === delMixedEv.event_id);
    assert.equal(mixedRow.membership_cleanup_status, "REVIEW_REQUIRED");
    const ownerJob = dump.membershipJobs.find((j) => j.event_id === delMixedEv.event_id && j.role_at_event === "OWNER");
    assert.equal(ownerJob.status, "OWNER_PROTECTED");
});

test("Phase 9.4: locationCleanup worker fences missing/invalid membership_id and retries RPC failures", async () => {
    const calls = [];
    const rpcCalls = [];
    const silentLog = { log() {}, warn() {}, error() {} };
    const baseJob = {
        id: randomUUID(),
        operation: "StopMemberLocation",
        group_id: randomUUID(),
        user_id: randomUUID(),
        membership_id: randomUUID(),
        lease_token: randomUUID(),
        attempts: 1
    };

    // Missing membership_id routed to review without calling Location RPC
    const missingStatus = await processCleanupJob(
        { ...baseJob, membership_id: null },
        {
            logger: silentLog,
            rpc: async (name, args) => { rpcCalls.push({ name, args }); return true; },
            stopMemberLocation: async (...a) => { calls.push(a); return { success: true }; }
        }
    );
    assert.equal(missingStatus, "review");
    assert.equal(calls.length, 0);
    assert.equal(rpcCalls[0].name, "review_location_cleanup");

    // Transient Location RPC error schedules retry
    const retryStatus = await processCleanupJob(
        baseJob,
        {
            logger: silentLog,
            rpc: async (name, args) => { rpcCalls.push({ name, args }); return true; },
            stopMemberLocation: async () => { throw new Error("UNAVAILABLE"); }
        }
    );
    assert.equal(retryStatus, "retry scheduled");

    // Subsequent retry succeeds with exact membership_id
    const doneStatus = await processCleanupJob(
        { ...baseJob, attempts: 2 },
        {
            logger: silentLog,
            rpc: async (name, args) => { rpcCalls.push({ name, args }); return true; },
            stopMemberLocation: async (g, u, opts) => { calls.push({ g, u, opts }); return { success: true }; }
        }
    );
    assert.equal(doneStatus, "done");
    assert.equal(calls[0].opts.membershipId, baseJob.membership_id);
});
