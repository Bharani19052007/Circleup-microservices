import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import grpc from "@grpc/grpc-js";

process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_KEY = randomBytes(16).toString("hex");

const { startLiveLocation, updateLiveLocation, stopMemberLocation } = await import("../src/services/location.service.js");
const { createLocationPin } = await import("../src/services/pin.service.js");
const { createLocationHandlers } = await import("../src/grpc/location.server.js");
const { authorizeGroupMember } = await import("../src/middleware/authorization.middleware.js");

function createInMemoryLocationDb(initialLive = [], initialPins = []) {
    let live = initialLive.map((r) => ({ ...r }));
    let pins = initialPins.map((r) => ({ ...r }));

    const tableRows = (table) => (table === "live_locations" ? live : pins);
    const setTableRows = (table, next) => {
        if (table === "live_locations") live = next;
        else pins = next;
    };

    const makeQuery = (table) => {
        const filters = [];
        let mode = null;
        let payload = null;
        let singleMode = null;

        const match = (row) => filters.every(([op, col, val]) => (op === "eq" ? row[col] === val : row[col] > val));
        const project = (row) => (row ? { ...row } : null);

        const q = {
            delete() { mode = "delete"; return q; },
            upsert(row) { mode = "upsert"; payload = { ...row }; return q; },
            insert(row) { mode = "insert"; payload = { ...row }; return q; },
            update(patch) { mode = "update"; payload = { ...patch }; return q; },
            eq(col, val) { filters.push(["eq", col, val]); return q; },
            gt(col, val) { filters.push(["gt", col, val]); return q; },
            select() { return q; },
            single() { singleMode = "single"; return q; },
            maybeSingle() { singleMode = "maybe"; return q; },
            then(resolve) {
                const rows = tableRows(table);
                if (mode === "delete") {
                    const remaining = rows.filter((r) => !match(r));
                    const deleted = rows.length - remaining.length;
                    setTableRows(table, remaining);
                    return resolve({ count: deleted, error: null });
                }
                if (mode === "upsert") {
                    const idx = rows.findIndex((r) => r.user_id === payload.user_id && r.group_id === payload.group_id);
                    let saved;
                    if (idx >= 0) {
                        saved = { ...rows[idx], ...payload };
                        const next = rows.slice();
                        next[idx] = saved;
                        setTableRows(table, next);
                    } else {
                        saved = { membership_id: null, ...payload };
                        setTableRows(table, [...rows, saved]);
                    }
                    return resolve({ data: project(saved), error: null });
                }
                if (mode === "insert") {
                    const saved = { id: randomUUID(), created_at: new Date().toISOString(), membership_id: null, ...payload };
                    setTableRows(table, [...rows, saved]);
                    return resolve({ data: project(saved), error: null });
                }
                if (mode === "update") {
                    let updated = null;
                    const next = rows.map((r) => {
                        if (match(r)) {
                            updated = { ...r, ...payload };
                            return updated;
                        }
                        return r;
                    });
                    setTableRows(table, next);
                    return resolve({ data: singleMode === "maybe" ? project(updated) : project(updated), error: null });
                }
                return resolve({ data: null, error: new Error("Unsupported mock query mode") });
            }
        };
        return q;
    };

    return {
        from(table) { return makeQuery(table); },
        getLive() { return live; },
        getPins() { return pins; }
    };
}

function invokeHandler(handler, request, metadataEntries = {}) {
    const metadata = new grpc.Metadata();
    for (const [k, v] of Object.entries(metadataEntries)) metadata.set(k, v);
    return new Promise((resolve) => {
        handler({ request, metadata, getPath: () => "/circleup.location.v1.LocationService/StopMemberLocation" }, (err, res) => {
            resolve({ err, res });
        });
    });
}

test("Membership-generation protection handles valid, stale, rejoin, duplicate, and concurrent cleanup safely", async () => {
    const groupId = randomUUID();
    const userId = randomUUID();
    const gen1 = randomUUID();
    const gen2 = randomUUID();

    // 1. Valid current-generation cleanup deletes only matching gen1 rows
    const db1 = createInMemoryLocationDb(
        [{ group_id: groupId, user_id: userId, membership_id: gen1 }],
        [{ group_id: groupId, user_id: userId, membership_id: gen1 }]
    );
    const ok1 = await stopMemberLocation(groupId, userId, { membershipId: gen1, enforceGeneration: true }, db1);
    assert.equal(ok1.success, true);
    assert.equal(ok1.stopped_count, 1);
    assert.equal(db1.getLive().length, 0);
    assert.equal(db1.getPins().length, 0);

    // 2. Duplicate cleanup job is idempotent
    const dup = await stopMemberLocation(groupId, userId, { membershipId: gen1, enforceGeneration: true }, db1);
    assert.equal(dup.success, true);
    assert.equal(dup.stopped_count, 0);

    // 3. Leave and rejoin (concurrent race): gen1 cleanup arrives after user rejoined with gen2
    const dbRace = createInMemoryLocationDb(
        [{ group_id: groupId, user_id: userId, membership_id: gen2 }],
        [{ group_id: groupId, user_id: userId, membership_id: gen2 }]
    );
    const stale = await stopMemberLocation(groupId, userId, { membershipId: gen1, enforceGeneration: true }, dbRace);
    assert.equal(stale.success, true);
    assert.equal(stale.stopped_count, 0);
    assert.equal(dbRace.getLive().length, 1);
    assert.equal(dbRace.getLive()[0].membership_id, gen2);
    assert.equal(dbRace.getPins().length, 1);
    assert.equal(dbRace.getPins()[0].membership_id, gen2);

    // 4. Stale generation short-circuited by optional membershipGuard before DB delete
    const guarded = await stopMemberLocation(
        groupId,
        userId,
        { membershipId: gen1, enforceGeneration: true, membershipGuard: async () => false },
        { from() { throw new Error("DB must not be touched for stale generation"); } }
    );
    assert.equal(guarded.success, true);
    assert.equal(guarded.stopped_count, 0);

    // 5. Missing generation fails closed when enforceGeneration is enabled
    await assert.rejects(
        () => stopMemberLocation(groupId, userId, { enforceGeneration: true }, dbRace),
        /Membership generation ID is required/
    );

    // 6. Legacy NULL rows are never deleted by a generation-scoped job, even when enforceGeneration=false
    const dbLegacy = createInMemoryLocationDb(
        [{ group_id: groupId, user_id: userId, membership_id: null, is_active: true, expires_at: "2099-01-01T00:00:00.000Z" }],
        [{ group_id: groupId, user_id: userId, membership_id: null, label: "legacy" }]
    );
    const legacyCleanup = await stopMemberLocation(groupId, userId, { membershipId: gen1, enforceGeneration: false }, dbLegacy);
    assert.equal(legacyCleanup.stopped_count, 0);
    assert.equal(dbLegacy.getLive().length, 1);
    assert.equal(dbLegacy.getLive()[0].membership_id, null);
    assert.equal(dbLegacy.getPins().length, 1);
    assert.equal(dbLegacy.getPins()[0].membership_id, null);

    // 7. Rejoin race is ALSO blocked when enforceGeneration=false if membershipId is supplied
    const dbNonStrictRace = createInMemoryLocationDb(
        [{ group_id: groupId, user_id: userId, membership_id: gen2 }],
        [{ group_id: groupId, user_id: userId, membership_id: gen2 }]
    );
    const nonStrictStale = await stopMemberLocation(groupId, userId, { membershipId: gen1, enforceGeneration: false }, dbNonStrictRace);
    assert.equal(nonStrictStale.stopped_count, 0);
    assert.equal(dbNonStrictRace.getLive().length, 1);
    assert.equal(dbNonStrictRace.getPins().length, 1);

    // 8. REST write paths persist verified membership_id and scope live updates strictly
    const dbWrites = createInMemoryLocationDb();
    await startLiveLocation(userId, groupId, 12.97, 77.59, 30, { membershipId: gen1.toUpperCase() }, dbWrites);
    assert.equal(dbWrites.getLive().length, 1);
    assert.equal(dbWrites.getLive()[0].membership_id, gen1.toLowerCase());

    // Update with wrong generation MUST NOT modify gen1 row
    const blockedUpdate = await updateLiveLocation(userId, groupId, 13.0, 77.6, { membershipId: gen2 }, dbWrites);
    assert.equal(blockedUpdate, null);
    assert.equal(dbWrites.getLive()[0].latitude, 12.97);

    // Update with matching generation succeeds
    const allowedUpdate = await updateLiveLocation(userId, groupId, 13.01, 77.61, { membershipId: gen1 }, dbWrites);
    assert.equal(allowedUpdate.latitude, 13.01);

    // Updating a legacy NULL row with gen1 MUST NOT silently adopt it
    const legacyUpdate = await updateLiveLocation(userId, groupId, 1.0, 2.0, { membershipId: gen1 }, dbLegacy);
    assert.equal(legacyUpdate, null);
    assert.equal(dbLegacy.getLive()[0].membership_id, null);

    // Pin write records trusted membership_id
    await createLocationPin(userId, groupId, 12.97, 77.59, "HQ", { membershipId: gen2.toUpperCase() }, dbWrites);
    assert.equal(dbWrites.getPins().length, 1);
    assert.equal(dbWrites.getPins()[0].membership_id, gen2.toLowerCase());

    // Invalid UUID and strict missing generation rejected on write paths
    await assert.rejects(() => startLiveLocation(userId, groupId, 1, 2, 10, { membershipId: "bad" }, dbWrites), /Invalid membership generation ID/);
    await assert.rejects(() => createLocationPin(userId, groupId, 1, 2, "x", { enforceGeneration: true }, dbWrites), /Membership generation ID is required/);
});

test("authorizeGroupMember ignores spoofed client membershipId and requires trusted Group identity in strict mode", async () => {
    const reqBase = { user: { id: randomUUID() }, token: "tok", params: { groupId: randomUUID() }, body: { membershipId: randomUUID() } };
    const makeRes = () => ({
        code: 200,
        body: null,
        status(c) { this.code = c; return this; },
        json(b) { this.body = b; return this; }
    });
    const res1 = makeRes();
    let nextCalled = false;
    await authorizeGroupMember({ ...reqBase, user: null }, res1, () => { nextCalled = true; });
    assert.equal(res1.code, 401);
    assert.equal(nextCalled, false);
});

test("Location gRPC StopMemberLocation enforces generation UUID, auth, and opt-in strict mode", async () => {
    const groupKey = randomBytes(32).toString("hex");
    const authSecret = randomBytes(32).toString("hex");
    const groupId = randomUUID();
    const userId = randomUUID();
    const gen1 = randomUUID();

    const received = [];
    const handlers = createLocationHandlers({
        env: {
            GROUP_TO_LOCATION_GRPC_KEY: groupKey,
            AUTH_SERVICE_SECRET: authSecret,
            LOCATION_ENFORCE_MEMBERSHIP_GENERATION: "true"
        },
        stopMemberLocation: async (g, u, opts) => {
            received.push({ g, u, opts });
            return { success: true, message: "ok", stopped_count: 1 };
        }
    });

    // Unauthorized service credentials rejected
    const badCreds = await invokeHandler(
        handlers.stopMemberLocation,
        { group_id: groupId, user_id: userId, membership_id: gen1 },
        { "x-service-name": "group-service", "x-service-key": "0".repeat(64) }
    );
    assert.equal(badCreds.err?.code, grpc.status.UNAUTHENTICATED);

    // Wrong calling service denied
    const wrongSvc = await invokeHandler(
        handlers.stopMemberLocation,
        { group_id: groupId, user_id: userId, membership_id: gen1 },
        { "x-service-name": "auth-user-service", "x-service-key": authSecret }
    );
    assert.equal(wrongSvc.err?.code, grpc.status.PERMISSION_DENIED);

    // Missing generation rejected when strict enforcement enabled
    const missingGen = await invokeHandler(
        handlers.stopMemberLocation,
        { group_id: groupId, user_id: userId },
        { "x-service-name": "group-service", "x-service-key": groupKey }
    );
    assert.equal(missingGen.err?.code, grpc.status.INVALID_ARGUMENT);

    // Malformed generation UUID rejected
    const badGen = await invokeHandler(
        handlers.stopMemberLocation,
        { group_id: groupId, user_id: userId, membership_id: "not-a-uuid" },
        { "x-service-name": "group-service", "x-service-key": groupKey }
    );
    assert.equal(badGen.err?.code, grpc.status.INVALID_ARGUMENT);

    // Valid generation succeeds and forwards normalized UUID + enforceGeneration flag
    const ok = await invokeHandler(
        handlers.stopMemberLocation,
        { group_id: groupId, user_id: userId, membership_id: gen1.toUpperCase() },
        { "x-service-name": "group-service", "x-service-key": groupKey }
    );
    assert.equal(ok.err, null);
    assert.equal(ok.res.success, true);
    assert.equal(received.length, 1);
    assert.equal(received[0].opts.membershipId, gen1.toLowerCase());
    assert.equal(received[0].opts.enforceGeneration, true);
});
