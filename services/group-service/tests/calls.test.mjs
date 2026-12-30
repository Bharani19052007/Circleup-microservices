import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { once } from "node:events";
import express from "express";
import { AccessToken, TrackSource, TokenVerifier } from "livekit-server-sdk";
import { createCalls, CallError } from "../src/calls/service.js";

const group = randomUUID(), owner = randomUUID(), user = randomUUID();
const config = { url: "ws://127.0.0.1:17880", key: randomUUID(),
    secret: randomBytes(32).toString("hex"), ttl: 60 };
Object.assign(process.env, {
    SUPABASE_URL: "http://127.0.0.1:1", AUTH_SUPABASE_URL: "http://127.0.0.1:1",
    SUPABASE_SECRET_KEY: randomUUID(), AUTH_SUPABASE_PUBLISHABLE_KEY: randomUUID(),
    SUPABASE_SCHEMA: "group_service"
});
const { configuration, mountCalls } = await import("../src/calls/http.js");
const { default: auth } = await import("../src/config/supabaseAuth.js");

function fixture() {
    let row, room, entry;
    const state = { active: true, generation: randomUUID(), live: [],
        flags: { VOICE_CALLS: true, VIDEO_CALLS: true } };
    const store = {
        flags: async () => state.flags,
        member: async (_, id) => state.removed ? null :
            { id: state.generation, role: id === owner ? "OWNER" : "MEMBER" },
        async reserve(fields) {
            if (row && row.status !== "ended") throw new CallError(409, "conflict");
            return row = { ...fields, status: "creating", id: randomUUID() };
        },
        transition: async (old, status, fields) => row = { ...old, status, ...fields },
        find: async (g, id) => g === group && (!id || id === row.id) ? row : null,
        byRoom: async name => name === row.room_name ? row : null,
        pending: async () => row?.status === "ended" ? [] : [row],
        participants: async () => entry ? [entry] : [],
        admit: async (_, user_id, membership_id) => entry = { user_id, membership_id },
        connected: async (e, value) => e.connected = value,
        revoke: async () => entry.revoked = true,
        disconnectAll: async () => entry = null
    };
    const rooms = {
        createRoom: async ({ name }) => room = { name, sid: randomUUID() },
        listRooms: async () => room ? [room] : [],
        listParticipants: async () => state.live,
        async updateParticipant(_, id, { permission }) {
            const p = state.live.find(p => p.identity === id);
            p.permission = permission;
            return p;
        },
        removeParticipant: async () => state.live = [],
        deleteRoom: async () => room = null
    };
    const deps = { store, rooms, config, statusOf: async () => ({ exists: true, active: state.active }) };
    const calls = createCalls(deps);
    async function participant() {
        const { token } = await calls.request("join", group, user, row.id);
        const claims = await new TokenVerifier(config.key, config.secret).verify(token);
        return { identity: user, metadata: claims.metadata };
    }
    return { participant, state, deps, calls, start: (type = "voice") => calls.start(group, owner, type),
        request: (action, id = user) => calls.request(action, group, id, row.id) };
}

test("disabled by default and invalid settings fail startup", () => {
    assert.equal(configuration({}), null);
    const env = { LIVEKIT_ENABLED: "true", LIVEKIT_URL: config.url, LIVEKIT_API_KEY: config.key,
        LIVEKIT_API_SECRET: config.secret };
    assert.equal(configuration(env).ttl, 60);
    for (const patch of [{ LIVEKIT_TOKEN_TTL_SECONDS: 301 }, { LIVEKIT_API_SECRET: "" },
        { NODE_ENV: "production" }, { LIVEKIT_URL: "ws://example.org" }])
        assert.throws(() => configuration({ ...env, ...patch }));
});
for (const type of ["voice", "video"]) test(type + " scoped grants and repeat join", async () => {
    const f = fixture();
    await f.start(type);
    for (let i = 0; i < 2; i++) {
        const { token } = await f.request("join");
        const claims = await new TokenVerifier(config.key, config.secret).verify(token);
        assert.equal(claims.sub, user);
        assert.equal(claims.video.canUpdateOwnMetadata, false);
        assert.ok(claims.metadata && !claims.metadata.includes(f.state.generation));
        assert.equal(claims.video.room, (await f.deps.rooms.listRooms())[0].name);
        assert.equal(claims.video.canPublish, false);
        assert.equal(claims.video.canSubscribe, false);
        assert.ok(!claims.video.roomCreate);
        f.state.live = [{ identity: user, metadata: claims.metadata }];
        await f.calls.sweep();
        const permission = f.state.live[0].permission;
        assert.ok(permission.canPublish && permission.canSubscribe && !permission.canPublishData);
        assert.deepEqual(permission.canPublishSources, type === "voice" ? [TrackSource.MICROPHONE] :
            [TrackSource.MICROPHONE, TrackSource.CAMERA]);
        assert.equal(claims.video.canPublishData, false);
        assert.ok(!claims.video.roomAdmin && claims.video.roomJoin);
        assert.ok(Math.abs(claims.exp - Date.now()/1000 - config.ttl) < 2);
    }
    assert.equal((await f.deps.store.participants()).length, 1);
});
test("explicit features, owner controls, membership, account status, group scope", async () => {
    const f = fixture();
    f.state.flags.VOICE_CALLS = false;
    for (const type of ["voice", "video"]) await assert.rejects(f.start(type), { status: 403 });
    f.state.flags = { VOICE_CALLS: true };
    await assert.rejects(f.start("video"), { status: 403 });
    const { id, can_end } = await f.calls.start(group, user, "voice");
    assert.equal(can_end, false);
    await assert.rejects(f.calls.request("join", randomUUID(), user, id), { status: 404 });
    await assert.rejects(f.request("end"), { status: 403 });
    f.state.active = false;
    await assert.rejects(f.request("join"), { status: 403 });
    f.state.active = true;
    f.state.removed = true;
    await assert.rejects(f.request("join"), { status: 403 });
});
test("concurrent starts, cleanup retry and creation failure", async () => {
    const f = fixture();
    const results = await Promise.allSettled([f.start(), f.start()]);
    assert.deepEqual(results.map(r => r.status).sort(), ["fulfilled", "rejected"]);
    const del = f.deps.rooms.deleteRoom;
    f.deps.rooms.deleteRoom = async () => { throw Error("outage"); };
    await assert.rejects(f.request("end", owner));
    await assert.rejects(f.request("join"), { status: 409 });
    f.deps.rooms.deleteRoom = del;
    await f.calls.sweep();
    assert.equal((await f.request("details")).status, "ended");
    f.deps.rooms.createRoom = async () => { throw Error("outage"); };
    await assert.rejects(f.start());
    assert.equal((await f.request("details")).status, "ended");
});
test("reconcile replaced membership, leave, suspended user, disabled features", async () => {
    const f = fixture();
    await f.start();
    for (const cause of ["generation", "leave", "active"]) {
        await f.request("join");
        f.state.live = [await f.participant()];
        if (cause === "generation") f.state.generation = randomUUID();
        if (cause === "active") f.state.active = false;
        if (cause === "leave") await f.request("leave");
        await f.calls.sweep();
        assert.equal(f.state.live.length, 0);
    }
    f.state.flags = {};
    await f.calls.sweep();
    assert.equal((await f.deps.rooms.listRooms()).length, 0);
});
test("REST identity, raw signed webhooks, duplicate and reordered events", async t => {
    const f = fixture(), app = express();
    auth.auth.getUser = async () => ({ data: { user: { id: owner } } });
    mountCalls(app, config, f.deps);
    app.use(express.json());
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port;
    const base = url + "/api/groups/" + group + "/calls";
    assert.equal((await fetch(base + "/active")).status, 401);
    const headers = { authorization: "Bearer synthetic", "content-type": "application/json" };
    const wrong = await fetch(base, { method: "POST", headers: { ...headers, "content-type": "text/plain" }, body: "bad" });
    assert.equal(wrong.status, 415);
    assert.equal(wrong.headers.get("cache-control"), "no-store");
    assert.equal((await fetch(base, { method: "POST", headers, body: JSON.stringify({ text: "a".repeat(4096) }) })).status, 413);
    const response = await fetch(base, { method: "POST", headers,
        body: JSON.stringify({ type: "voice", user_id: user, room_name: "spoof" }) });
    assert.equal(response.status, 201);
    const session = (await response.json()).data;
    assert.ok(!("token" in session));
    const admission = await fetch(base + "/" + session.id + "/join", { method: "POST", headers });
    assert.equal(admission.status, 200);
    assert.equal(admission.headers.get("cache-control"), "no-store");
    const grant = (await admission.json()).data;
    assert.ok(grant.token && grant.url === config.url);
    assert.ok(![...admission.headers.values(), admission.url].some(v => v.includes(grant.token)));
    const [room] = await f.deps.rooms.listRooms();
    assert.notEqual(room.name, "spoof");
    await f.request("join");
    f.state.live = [await f.participant()];
    const body = JSON.stringify({ event: "participant_left", room, participant: { identity: user } }, null, 2);
    const signer = new AccessToken(config.key, config.secret);
    signer.sha256 = createHash("sha256").update(body).digest("base64");
    const authorization = await signer.toJwt();
    const post = raw => fetch(url + "/api/webhooks/livekit", { method: "POST", body: raw,
        headers: { authorization, "content-type": "application/webhook+json" } });
    assert.equal((await fetch(url + "/api/webhooks/livekit", { method: "POST", body,
        headers: { authorization: "invalid", "content-type": "application/json" } })).status, 401);
    assert.equal((await post(body + " ")).status, 401);
    for (let i = 0; i < 2; i++) assert.equal((await post(body)).status, 204);
    const [entry] = await f.deps.store.participants();
    assert.equal(entry.connected, true);
    f.state.live = [];
    await f.calls.event({ event: "participant_joined", room });
    assert.equal(entry.connected, false);
    await f.deps.rooms.deleteRoom();
    await f.calls.event({ event: "room_finished", room });
    assert.equal((await f.request("details")).status, "ended");
});

test("expired grant is rejected by LiveKit verifier", async () => {
    const token = new AccessToken(config.key, config.secret, { identity: user, ttl: -120 });
    token.addGrant({ room: randomUUID(), roomJoin: true });
    await assert.rejects(new TokenVerifier(config.key, config.secret).verify(await token.toJwt()),
        error => error.code === "ERR_JWT_EXPIRED");
});

test("Auth outage and missing status fail closed, unknown rooms are ignored", async () => {
    const f = fixture();
    await f.start();
    const unavailable = createCalls({ ...f.deps, statusOf: async () => { throw Error("unavailable"); } });
    const missing = createCalls({ ...f.deps, statusOf: async () => ({}) });
    const { id } = await f.request("details");
    await assert.rejects(unavailable.request("join", group, user, id), { status: 503 });
    await assert.rejects(missing.request("join", group, user, id), { status: 403 });
    await f.calls.event({ event: "room_finished", room: { name: "unknown" } });
    assert.equal((await f.request("details")).status, "active");
    assert.deepEqual(await f.deps.store.participants(), []);
});

test("disabled Group API keeps health and does not mount webhooks", async t => {
    process.env.LIVEKIT_ENABLED = "false";
    const { default: app } = await import("../src/app.js");
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    assert.equal((await (await fetch(base + "/health")).json()).status, "UP");
    assert.equal((await fetch(base + "/api/webhooks/livekit", { method: "POST" })).status, 404);
    assert.equal(app.locals.calls, undefined);
});

test("both roles start and rejoin, only current owner ends, all feature combinations", async () => {
    for (const actor of [owner, user]) for (const type of ["voice", "video"]) {
        for (const voice of [false, true]) for (const video of [false, true]) {
            const f = fixture();
            f.state.flags = { VOICE_CALLS: voice, VIDEO_CALLS: video };
            const start = f.calls.start(group, actor, type);
            if (!voice || (type === "video" && !video)) {
                await assert.rejects(start, { status: 403 });
                continue;
            }
            const session = await start;
            assert.equal(session.can_end, actor === owner);
            await f.request("join", actor);
            await f.request("leave", actor);
            assert.equal((await f.request("join", actor)).call.can_end, actor === owner);
            await assert.rejects(f.request("end", user), { status: 403 });
            for (const missing of type === "video" ? ["VOICE_CALLS", "VIDEO_CALLS"] : ["VOICE_CALLS"]) {
                delete f.state.flags[missing];
                await assert.rejects(f.request("join", actor), { status: 403 });
                f.state.flags[missing] = true;
            }
            assert.equal((await f.request("end", owner)).status, "ended");
        }
    }
});

test("end wins during issuance and stale events cannot resurrect a session", async () => {
    const f = fixture();
    await f.start();
    const [room] = await f.deps.rooms.listRooms();
    f.deps.store.admit = async () => f.request("end", owner);
    await assert.rejects(f.request("join"), { status: 409 });
    await f.calls.event({ event: "room_started", room });
    assert.equal((await f.request("details")).status, "ended");
});

test("failed leave retries on sweep and an Auth outage fails closed", async () => {
    const f = fixture();
    await f.start();
    await f.request("join");
    f.state.live = [await f.participant()];
    const remove = f.deps.rooms.removeParticipant;
    f.deps.rooms.removeParticipant = async () => { throw Error("unreachable"); };
    await assert.rejects(f.request("leave"), { status: 503 });
    assert.equal(f.state.live[0].permission.canPublish, false);
    assert.equal(f.state.live[0].permission.canSubscribe, false);
    f.deps.rooms.removeParticipant = remove;
    await f.calls.sweep();
    assert.equal(f.state.live.length, 0);
    await f.request("join");
    f.state.live = [await f.participant()];
    await createCalls({ ...f.deps, statusOf: async () => { throw Error("outage"); } }).sweep();
    assert.equal(f.state.live.length, 0);
});

test("one failed kick does not prevent later removals and requests webhook retry", async () => {
    const f = fixture();
    await f.start();
    const [room] = await f.deps.rooms.listRooms();
    f.state.live = [{ identity: "unknown" }, { identity: user }];
    const attempts = [];
    f.deps.rooms.removeParticipant = async (_, identity) => {
        attempts.push(identity);
        if (identity === "unknown") throw Error("unavailable");
    };
    await assert.rejects(f.calls.event({ event: "participant_joined", room }), { status: 503 });
    assert.deepEqual(attempts, ["unknown", user]);
});

test("webhook and sweep serialize Auth work, retry after group deletion", async () => {
    const f = fixture();
    await f.start();
    await f.request("join");
    const [room] = await f.deps.rooms.listRooms();
    f.state.live = [await f.participant()];
    let pending = 0, peak = 0;
    const calls = createCalls({ ...f.deps, statusOf: async () => {
        peak = Math.max(peak, ++pending);
        await new Promise(resolve => setTimeout(resolve, 5));
        pending--;
        return { exists: true, active: true };
    } });
    await Promise.all([calls.sweep(), calls.event({ event: "participant_joined", room }), calls.sweep()]);
    assert.equal(peak, 1);
    (await f.deps.store.pending())[0].group_id = null;
    await calls.sweep();
    assert.equal((await f.deps.rooms.listRooms()).length, 0);
});

test("reject cross-group and cross-call records even if repository lookup is stale", async () => {
    const f = fixture();
    const { id } = await f.start();
    const [row] = await f.deps.store.pending();
    f.deps.store.find = async () => row;
    await assert.rejects(f.calls.request("join", randomUUID(), user, id), { status: 404 });
    await assert.rejects(f.calls.request("join", group, user, randomUUID()), { status: 404 });
});

test("a grant from before rejoining cannot use or revoke a replacement admission", async () => {
    const f = fixture();
    await f.start();
    const old = await f.participant();
    f.state.generation = randomUUID();
    const fresh = await f.participant();
    for (const stale of [old, { identity: user }]) {
        f.state.live = [stale];
        await f.calls.sweep();
        assert.equal(f.state.live.length, 0);
        assert.ok(!(await f.deps.store.participants())[0].revoked);
    }
    f.state.live = [fresh];
    await f.calls.sweep();
    assert.equal(f.state.live.length, 1);
});

test("demo keeps credentials off application URLs, storage and logs", async () => {
    const { readFile } = await import("node:fs/promises");
    const page = await readFile(new URL("../demo/index.html", import.meta.url), "utf8");
    assert.doesNotMatch(page, /localStorage|sessionStorage|console\.|access_token|location\.|document\.cookie/);
    assert.match(page, /setLogLevel\("silent"\)/);
    assert.match(page, /delete grant\.token/);
    assert.equal(page.match(/grant\.token/g).length, 2);
});

test("failed permission activation remains restricted until reconciliation succeeds", async () => {
    const f = fixture();
    await f.start();
    const live = await f.participant();
    f.state.live = [live];
    const update = f.deps.rooms.updateParticipant;
    f.deps.rooms.updateParticipant = async () => { throw Error("unavailable"); };
    const [room] = await f.deps.rooms.listRooms();
    await assert.rejects(f.calls.event({ event: "participant_joined", room }), { status: 503 });
    assert.ok(!live.permission);
    f.deps.rooms.updateParticipant = update;
    await f.calls.sweep();
    assert.equal(live.permission.canSubscribe, true);
    assert.equal(live.permission.canPublish, true);
});

test("eviction passes bounded bigint revokeTokenTs (+1s) on leave and unauthorized sweep", async () => {
    const f = fixture();
    await f.start();
    const callsMade = [];
    const remove = f.deps.rooms.removeParticipant;
    f.deps.rooms.removeParticipant = async (room, identity, options) => {
        callsMade.push({ room, identity, options });
        return remove(room, identity, options);
    };
    await f.request("join");
    f.state.live = [await f.participant()];
    const beforeLeave = BigInt(Math.floor(Date.now() / 1000) + 1);
    await f.request("leave");
    const afterLeave = BigInt(Math.floor(Date.now() / 1000) + 1);
    await f.request("join");
    f.state.live = [await f.participant()];
    f.state.active = false;
    const beforeSweep = BigInt(Math.floor(Date.now() / 1000) + 1);
    await f.calls.sweep();
    const afterSweep = BigInt(Math.floor(Date.now() / 1000) + 1);
    assert.equal(callsMade.length, 2);
    assert.equal(callsMade[0].identity, user);
    assert.equal(typeof callsMade[0].options?.revokeTokenTs, "bigint");
    assert.ok(callsMade[0].options.revokeTokenTs >= beforeLeave && callsMade[0].options.revokeTokenTs <= afterLeave);
    assert.equal(callsMade[1].identity, user);
    assert.equal(typeof callsMade[1].options?.revokeTokenTs, "bigint");
    assert.ok(callsMade[1].options.revokeTokenTs >= beforeSweep && callsMade[1].options.revokeTokenTs <= afterSweep);
});

// Phase 7 deterministic clock helper and LiveKit strict-`>` revocation simulator
function clockFixture(startMs = 1_800_000_000_250) {
    let nowMs = startMs;
    const sleeps = [];
    const clock = {
        now: () => nowMs,
        sleep: async ms => { sleeps.push(ms); nowMs += ms; }
    };
    const f = fixture();
    const revocations = new Map();
    const removeCalls = [];
    const origRemove = f.deps.rooms.removeParticipant;
    f.deps.rooms.removeParticipant = async (room, identity, options) => {
        removeCalls.push({ room, identity, options, atMs: nowMs });
        if (options?.revokeTokenTs !== undefined) {
            const key = room + ":" + identity;
            const prev = revocations.get(key) ?? 0n;
            if (options.revokeTokenTs > prev) revocations.set(key, options.revokeTokenTs);
        }
        return origRemove(room, identity, options);
    };
    const isRejectedByLiveKit = (room, identity, nbfSec) => {
        const cutoff = revocations.get(room + ":" + identity);
        return cutoff !== undefined && cutoff > BigInt(nbfSec);
    };
    const calls = createCalls({ ...f.deps, clock });
    const req = (action, id = user) => calls.request(action, group, id, f.deps.store.pending ? undefined : undefined);
    return {
        f, calls, clock, sleeps, removeCalls, revocations, isRejectedByLiveKit,
        advanceMs: ms => { nowMs += ms; },
        nowSec: () => Math.floor(nowMs / 1000)
    };
}

test("Phase 7: token issued and revoked within the same second is rejected by strict cutoff", async () => {
    const c = clockFixture(1_800_000_000_100);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    const issuedNbf = c.nowSec();
    await c.calls.request("join", group, user, call.id);
    c.f.state.live = [{ identity: user, metadata: (await new TokenVerifier(config.key, config.secret).verify((await c.calls.request("join", group, user, call.id)).token)).metadata }];
    c.advanceMs(200); // still same Unix second!
    assert.equal(c.nowSec(), issuedNbf);
    await c.calls.request("leave", group, user, call.id);
    assert.equal(c.removeCalls[0].options.revokeTokenTs, BigInt(issuedNbf + 1));
    assert.equal(c.isRejectedByLiveKit(room.name, user, issuedNbf), true);
});

test("Phase 7: token issued before revocation is rejected", async () => {
    const c = clockFixture(1_800_000_000_000);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    const olderNbf = c.nowSec();
    await c.calls.request("join", group, user, call.id);
    c.advanceMs(5000);
    await c.calls.request("leave", group, user, call.id);
    assert.equal(c.isRejectedByLiveKit(room.name, user, olderNbf), true);
    assert.equal(c.removeCalls[0].options.revokeTokenTs, BigInt(c.nowSec() + 1));
});

test("Phase 7: legitimate fresh rejoin waits for revocation boundary without bypassing cutoff", async () => {
    const c = clockFixture(1_800_000_000_200);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    const oldNbf = c.nowSec();
    await c.calls.request("join", group, user, call.id);
    await c.calls.request("leave", group, user, call.id);
    // Attempt immediate rejoin in the exact same second (1_800_000_000_200)
    await c.calls.request("join", group, user, call.id);
    assert.equal(c.sleeps.length, 1);
    assert.ok(c.sleeps[0] >= 800 && c.sleeps[0] <= 1000);
    // Old token remains revoked; fresh token timestamp equals or exceeds cutoff
    assert.equal(c.isRejectedByLiveKit(room.name, user, oldNbf), true);
    assert.equal(c.isRejectedByLiveKit(room.name, user, c.nowSec()), false);
});

test("Phase 7: already-disconnected participant leaving still triggers revokeTokenTs eviction", async () => {
    const c = clockFixture(1_800_000_000_300);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    const issuedNbf = c.nowSec();
    await c.calls.request("join", group, user, call.id);
    c.f.state.live = []; // absent from listParticipants!
    await c.calls.request("leave", group, user, call.id);
    assert.equal(c.removeCalls.length, 1);
    assert.equal(c.removeCalls[0].identity, user);
    assert.equal(c.removeCalls[0].options.revokeTokenTs, BigInt(issuedNbf + 1));
    assert.equal(c.isRejectedByLiveKit(room.name, user, issuedNbf), true);
});

test("Phase 7: repeated leave requests stay idempotent and keep monotonic cutoff", async () => {
    const c = clockFixture(1_800_000_000_100);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    await c.calls.request("join", group, user, call.id);
    c.f.state.live = [];
    await c.calls.request("leave", group, user, call.id);
    const firstCutoff = c.removeCalls[0].options.revokeTokenTs;
    await c.calls.request("leave", group, user, call.id);
    assert.equal(c.removeCalls.length, 2);
    assert.ok(c.removeCalls[1].options.revokeTokenTs >= firstCutoff);
    c.advanceMs(3000);
    await c.calls.request("leave", group, user, call.id);
    assert.ok(c.revocations.get(room.name + ":" + user) > firstCutoff);
});

test("Phase 7: failed absent leave retries on sweep until eviction succeeds", async () => {
    const c = clockFixture(1_800_000_000_100);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    await c.calls.request("join", group, user, call.id);
    c.f.state.live = []; // absent
    const workingRemove = c.f.deps.rooms.removeParticipant;
    c.f.deps.rooms.removeParticipant = async () => { throw Error("transient outage"); };
    await assert.rejects(c.calls.request("leave", group, user, call.id), { status: 503 });
    // Restore LiveKit and sweep — absent revoked entry must retry and succeed once!
    c.f.deps.rooms.removeParticipant = workingRemove;
    await c.calls.sweep();
    assert.equal(c.removeCalls.length, 1);
    assert.equal(c.isRejectedByLiveKit(room.name, user, c.nowSec()), true);
    // Subsequent sweep must NOT spam LiveKit again
    await c.calls.sweep();
    assert.equal(c.removeCalls.length, 1);
});

test("Phase 7: concurrent eviction during join invalidates in-flight issuance", async () => {
    const c = clockFixture(1_800_000_000_200);
    const call = await c.calls.start(group, owner, "voice");
    const origAdmit = c.f.deps.store.admit;
    c.f.deps.store.admit = async (...args) => {
        const res = await origAdmit(...args);
        // Simulate simultaneous leave/evict occurring inside the same Unix second before token release
        c.f.deps.store.admit = origAdmit;
        await c.calls.request("leave", group, user, call.id);
        return res;
    };
    await assert.rejects(c.calls.request("join", group, user, call.id), { status: 409 });
    assert.equal((await c.f.deps.store.participants())[0].revoked, true);
    assert.equal(c.removeCalls.length, 1);
});

test("Phase 7: membership removal while absent revokes credentials and subsequent rejoin succeeds", async () => {
    const c = clockFixture(1_800_000_000_200);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    const oldNbf = c.nowSec();
    await c.calls.request("join", group, user, call.id);
    c.f.state.live = []; // disconnected before removal
    c.f.state.generation = randomUUID(); // removed and rejoined with a new membership_id
    await c.calls.sweep();
    assert.equal(c.removeCalls.length, 1);
    assert.equal(c.isRejectedByLiveKit(room.name, user, oldNbf), true);
    assert.equal((await c.f.deps.store.participants())[0].revoked, true);
    // New membership can legitimately rejoin after waiting past the revocation boundary
    await c.calls.request("join", group, user, call.id);
    assert.equal(c.isRejectedByLiveKit(room.name, user, c.nowSec()), false);
    assert.equal((await c.f.deps.store.participants())[0].revoked, undefined);
});

test("Phase 7: account suspension reconciliation revokes disconnected participant", async () => {
    const c = clockFixture(1_800_000_000_200);
    const call = await c.calls.start(group, owner, "voice");
    const [room] = await c.f.deps.rooms.listRooms();
    const oldNbf = c.nowSec();
    await c.calls.request("join", group, user, call.id);
    c.f.state.live = []; // already disconnected
    c.f.state.active = false; // suspended in Auth
    await c.calls.sweep();
    assert.equal(c.removeCalls.length, 1);
    assert.equal(c.isRejectedByLiveKit(room.name, user, oldNbf), true);
    assert.equal((await c.f.deps.store.participants())[0].revoked, true);
});

test("Phase 7: OWNER and MEMBER permissions preserved under new revocation handling", async () => {
    const c = clockFixture(1_800_000_000_200);
    c.f.state.flags = { VOICE_CALLS: true, VIDEO_CALLS: false };
    await assert.rejects(c.calls.start(group, user, "video"), { status: 403 });
    const call = await c.calls.start(group, user, "voice");
    assert.equal(call.can_end, false);
    await assert.rejects(c.calls.request("end", group, user, call.id), { status: 403 });
    await c.calls.request("join", group, user, call.id);
    await c.calls.request("leave", group, user, call.id);
    assert.equal((await c.calls.request("end", group, owner, call.id)).status, "ended");
});

test("Phase 7.1: LIVEKIT_INTERNAL_URL and LIVEKIT_ALLOWED_GROUP_IDS enforced strictly", async () => {
    const allowedGroup = group;
    const otherGroup = randomUUID();
    const env = {
        NODE_ENV: "production",
        LIVEKIT_ENABLED: "true",
        LIVEKIT_URL: "wss://localhost:17443",
        LIVEKIT_INTERNAL_URL: "http://livekit:7880",
        LIVEKIT_ALLOWED_GROUP_IDS: ` ${allowedGroup.toUpperCase()} `,
        LIVEKIT_API_KEY: config.key,
        LIVEKIT_API_SECRET: config.secret
    };
    const cfg = configuration(env);
    assert.equal(cfg.url, "wss://localhost:17443");
    assert.equal(cfg.internalUrl, "http://livekit:7880");
    assert.ok(cfg.allowedGroupIds.has(allowedGroup));
    assert.equal(cfg.allowedGroupIds.has(otherGroup), false);
    assert.throws(() => configuration({ ...env, LIVEKIT_ALLOWED_GROUP_IDS: "not-a-uuid" }));
    assert.throws(() => configuration({ ...env, LIVEKIT_INTERNAL_URL: "http://public.example.com:7880" }));
    assert.equal(configuration({ ...env, LIVEKIT_ALLOWED_GROUP_IDS: "" }).allowedGroupIds.size, 0);

    const f = fixture();
    const scopedCalls = createCalls({ ...f.deps, config: cfg });
    const activeCall = await scopedCalls.start(allowedGroup, owner, "voice");
    await assert.rejects(scopedCalls.start(otherGroup, owner, "voice"), { status: 403 });
    await assert.rejects(scopedCalls.request("active", otherGroup, owner), { status: 403 });
    await assert.rejects(scopedCalls.request("join", otherGroup, owner, activeCall.id), { status: 403 });

    // evictUserCalls removes and revokes even after a group is removed from allowlist
    const drainedCfg = { ...cfg, allowedGroupIds: new Set() };
    const drainedCalls = createCalls({ ...f.deps, config: drainedCfg });
    await scopedCalls.request("join", allowedGroup, user, activeCall.id);
    f.state.live = [{ identity: user }];
    await drainedCalls.evictUserCalls(user);
    assert.equal(f.state.live.length, 0);
    assert.equal((await f.deps.store.participants())[0].revoked, true);
});
