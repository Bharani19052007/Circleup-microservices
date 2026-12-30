import { createHmac, randomUUID } from "node:crypto";
import { AccessToken, TrackSource } from "livekit-server-sdk";

export class CallError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
const deny = (status, message) => { throw new CallError(status, message); };
const now = () => new Date().toISOString();
const allowed = (flags, type) => flags.VOICE_CALLS === true &&
    (type === "voice" || (type === "video" && flags.VIDEO_CALLS === true));

function summary({ id, group_id, call_type, status, started_at, ended_at }) {
    return { id, group_id, call_type, status, started_at, ended_at };
}

const MAX_REJOIN_WAIT_MS = 2000;
const defaultClock = {
    now: () => Date.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms))
};

export function createCalls({ store, rooms, statusOf, config, clock = defaultClock, lifecycle = null }) {
    const allowedGroups = config?.allowedGroupIds instanceof Set
        ? config.allowedGroupIds
        : null;
    let lifecycleRef = lifecycle;
    const nowSec = () => Math.floor(clock.now() / 1000);
    const minValidNbf = new Map();
    const pendingRevocations = new Map();
    const memberKey = (callId, userId) => callId + ":" + userId;

    function pruneCutoffs(sec) {
        for (const [key, cutoff] of minValidNbf) {
            if (cutoff <= sec) minValidNbf.delete(key);
        }
    }

    function recordCutoff(callId, userId, cutoff) {
        if (!callId) return;
        pruneCutoffs(nowSec());
        const key = memberKey(callId, userId);
        const prev = minValidNbf.get(key) ?? 0;
        if (cutoff > prev) minValidNbf.set(key, cutoff);
    }

    function cutoffFor(callId, userId, entry) {
        const sec = nowSec();
        pruneCutoffs(sec);
        const local = minValidNbf.get(memberKey(callId, userId)) ?? 0;
        const dbCutoff = entry?.revoked && entry.changed_at
            ? Math.floor(Date.parse(entry.changed_at) / 1000) + 1
            : 0;
        return Math.max(local, Number.isFinite(dbCutoff) ? dbCutoff : 0);
    }

    function clearCallTracking(callId) {
        const prefix = callId + ":";
        for (const key of minValidNbf.keys()) if (key.startsWith(prefix)) minValidNbf.delete(key);
        for (const key of pendingRevocations.keys()) if (key.startsWith(prefix)) pendingRevocations.delete(key);
    }

    // Public participant metadata must not expose the underlying membership UUID.
    const generation = (id, membership) => createHmac("sha256", config.secret)
        .update(id + ":" + membership).digest("base64url");

    async function authorize(group, user, type, { skipAllowlist = false } = {}) {
        if (!skipAllowlist && allowedGroups && !allowedGroups.has(group)) {
            deny(403, "Calling disabled");
        }
        let account;
        try { account = await statusOf(user); }
        catch { deny(503, "Account verification unavailable"); }
        if (account?.exists !== true || account.active !== true) deny(403, "Account inactive");
        const member = await store.member(group, user);
        if (!member || !["OWNER", "MEMBER"].includes(member.role)) deny(403, "Membership required");
        if (type && !allowed(await store.flags(group), type)) deny(403, "Calling disabled");
        return member;
    }

    async function evict(room, identity, callId, membershipId, authorizedAt) {
        // LiveKit v1.14.1 rejects tokens strictly when revokeTokenTs > token.nbf
        // (within a +/-60s server window) and records revocation even when the
        // participant is already absent. Adding +1s closes same-second issuance gaps.
        const cutoff = nowSec() + 1;
        const revokeTokenTs = BigInt(cutoff);
        const key = callId ? memberKey(callId, identity) : null;
        if (callId) recordCutoff(callId, identity, cutoff);
        try {
            await rooms.removeParticipant(room, identity, { revokeTokenTs });
            if (key) pendingRevocations.delete(key);
        } catch {
            if (key) pendingRevocations.set(key, { callId, room, identity, membershipId, authorizedAt });
            // Best effort when removal fails. Keep the operation retriable even if
            // permission reduction succeeds. It cannot invalidate existing grants.
            await rooms.updateParticipant(room, identity, { permission: {
                canPublish: false, canSubscribe: false, canPublishData: false, canUpdateMetadata: false
            } }).catch(() => {});
            deny(503, "Participant removal deferred");
        }
    }

    async function finish(call, actor = null) {
        if (call.status === "ended") return call;
        if (call.status !== "ending") {
            call = await store.transition(call, "ending", { ended_by: actor });
        }
        const existing = await rooms.listRooms([call.room_name]);
        if (existing.length) await rooms.deleteRoom(call.room_name);
        await store.disconnectAll(call.id);
        const ended = await store.transition(call, "ended", { ended_at: now() });
        clearCallTracking(call.id);
        return ended;
    }

    async function start(group, user, type) {
        if (!["voice", "video"].includes(type)) deny(400, "Invalid call type");
        const creator = await authorize(group, user, type);
        const call = await store.reserve({
            group_id: group, created_by: user, call_type: type,
            room_name: "cu-" + randomUUID()
        });
        try {
            const room = await rooms.createRoom({ name: call.room_name, emptyTimeout: 120, departureTimeout: 30 });
            if (!room.sid || room.name !== call.room_name) throw new Error("Room mismatch");
            return { ...summary(await store.transition(call, "active", { room_sid: room.sid, started_at: now() })), can_end: creator.role === "OWNER" };
        } catch (error) {
            // A timed out create can still reach LiveKit. Sweeps also inspect orphan rooms.
            await finish(call).catch(() => {});
            throw error;
        }
    }

    async function request(action, group, user, id) {
        let member = await authorize(group, user);
        let call = await store.find(group, id);
        if (!call || call.group_id !== group || (id && call.id !== id)) deny(404, "Call not found");
        if (action === "end") {
            if (member.role !== "OWNER") deny(403, "Owner required");
            return summary(await finish(call, user));
        }
        if (action === "details" || action === "active") return { ...summary(call), can_end: member.role === "OWNER" };
        if (call.status !== "active") deny(409, "Call inactive");
        if (action === "leave") {
            await store.revoke(call.id, user);
            // Revoke unconditionally even if the user is absent from listParticipants so
            // disconnected or unredeemed unexpired/refreshed tokens cannot be replayed.
            await evict(call.room_name, user, call.id, member.id);
            return { left: true };
        }
        if (action !== "join") deny(400, "Unknown operation");
        if (!allowed(await store.flags(group), call.call_type)) deny(403, "Calling disabled");
        let [room] = await rooms.listRooms([call.room_name]);
        if (!room || room.sid !== call.room_sid) deny(409, "Call inactive");
        const existing = (await store.participants(call.id)).find(p => p.user_id === user);
        let waitCutoff = cutoffFor(call.id, user, existing);
        if (waitCutoff > nowSec()) {
            // Wait boundedly past the revocation cutoff rather than bypassing revocation,
            // then fully re-authorize before minting a fresh token.
            while (waitCutoff > nowSec()) {
                const waitMs = waitCutoff * 1000 - clock.now();
                if (waitMs > MAX_REJOIN_WAIT_MS) deny(503, "Rejoin temporarily delayed");
                await clock.sleep(Math.max(waitMs, 1));
                waitCutoff = Math.max(waitCutoff, cutoffFor(call.id, user));
            }
            member = await authorize(group, user, call.call_type);
            call = await store.find(group, id);
            if (!call || call.group_id !== group || (id && call.id !== id)) deny(404, "Call not found");
            if (call.status !== "active") deny(409, "Call inactive");
            [room] = await rooms.listRooms([call.room_name]);
            if (!room || room.sid !== call.room_sid) deny(409, "Call inactive");
        }
        const mintSec = nowSec();
        const token = new AccessToken(config.key, config.secret, { identity: user, ttl: config.ttl,
            metadata: generation(call.id, member.id) });
        // A signed grant admits to signaling only. Enable media after live verification.
        token.addGrant({
            room: call.room_name, roomJoin: true, canUpdateOwnMetadata: false,
            canSubscribe: false, canPublish: false, canPublishData: false
        });
        // Sign privately. Release only after the DB admission guard and final state check.
        const signed = await token.toJwt();
        const latest = await authorize(group, user, call.call_type);
        if (latest.id !== member.id) deny(403, "Membership changed");
        if (cutoffFor(call.id, user) > mintSec) deny(409, "Admission invalidated");
        await store.admit(call.id, user, member.id);
        if (cutoffFor(call.id, user) > mintSec) {
            await store.revoke(call.id, user);
            deny(409, "Admission invalidated");
        }
        pendingRevocations.delete(memberKey(call.id, user));
        if ((await store.find(group, id))?.status !== "active") deny(409, "Call inactive");
        return { call: { ...summary(call), can_end: latest.role === "OWNER" }, url: config.url, token: signed, ttl_seconds: config.ttl };
    }

    // Events are hints. Read current room state instead of applying stale payloads.
    async function sync(call, room) {
        if (call.status === "ended") {
            if (room) await rooms.deleteRoom(call.room_name);
            clearCallTracking(call.id);
            return;
        }
        if (call.status === "creating" && clock.now() - Date.parse(call.created_at) < 60000) return;
        if (call.status !== "active" || !room || room.sid !== call.room_sid ||
            !call.group_id || !allowed(await store.flags(call.group_id), call.call_type)) {
            await finish(call);
            return;
        }
        const live = await rooms.listParticipants(call.room_name);
        const admitted = await store.participants(call.id);
        async function checkParticipant(participant) {
            const entry = admitted.find(row => row.user_id === participant.identity);
            let valid = false;
            const matches = entry && participant.metadata === generation(call.id, entry.membership_id);
            if (matches && !entry.revoked) {
                try {
                    const member = await authorize(call.group_id, entry.user_id, undefined, { skipAllowlist: true });
                    valid = member.id === entry.membership_id;
                } catch {
                    // Fail closed even on account verification outages.
                }
            }
            if (!valid) {
                // Kick first so a failed database update cannot leave unauthorized media running.
                await evict(call.room_name, participant.identity, call.id, entry?.membership_id, entry?.authorized_at);
                // A stale connection must never revoke a newer generation.
                if (matches && !entry.revoked) await store.revoke(call.id, entry.user_id, entry.authorized_at);
                return;
            }
            if (!participant.permission?.canPublish || !participant.permission?.canSubscribe) {
                // UpdateParticipant targets an identity. Recheck admission before granting
                // and verify which live session received the update.
                const current = await store.find(call.group_id, call.id);
                const latest = (await store.participants(call.id)).find(p => p.user_id === entry.user_id);
                if (current?.status !== "active" || current.room_sid !== room.sid ||
                    !latest || latest.revoked || latest.membership_id !== entry.membership_id ||
                    latest.authorized_at !== entry.authorized_at ||
                    !allowed(await store.flags(call.group_id), call.call_type)) return;
                const sources = [TrackSource.MICROPHONE];
                if (call.call_type === "video") sources.push(TrackSource.CAMERA);
                const updated = await rooms.updateParticipant(call.room_name, participant.identity, {
                    permission: { canPublish: true, canSubscribe: true, canPublishData: false,
                        canUpdateMetadata: false, canPublishSources: sources }
                });
                if (updated.sid !== participant.sid || updated.metadata !== participant.metadata) {
                    await evict(call.room_name, participant.identity, call.id, entry.membership_id, entry.authorized_at);
                    return;
                }
            }
            if (!entry.connected) await store.connected(entry, true);
        }
        // A failed kick must not shield later participants from verification.
        let deferred = false;
        for (const participant of live) {
            try { await checkParticipant(participant); }
            catch { deferred = true; }
        }
        for (const row of admitted) {
            if (live.some(p => p.identity === row.user_id)) continue;
            const key = memberKey(call.id, row.user_id);
            if (row.revoked) {
                const retry = pendingRevocations.get(key);
                if (retry && retry.membershipId === row.membership_id) {
                    try { await evict(call.room_name, row.user_id, call.id, row.membership_id, row.authorized_at); }
                    catch { deferred = true; }
                }
                continue;
            }
            // Disconnected unrevoked rows may still hold unexpired/refreshed tokens.
            let valid = false;
            try {
                const member = await authorize(call.group_id, row.user_id, undefined, { skipAllowlist: true });
                valid = member.id === row.membership_id;
            } catch {
                // Fail closed on account verification outage or unauthorized state.
            }
            if (!valid) {
                try {
                    await evict(call.room_name, row.user_id, call.id, row.membership_id, row.authorized_at);
                    await store.revoke(call.id, row.user_id, row.authorized_at);
                } catch { deferred = true; }
                continue;
            }
            if (row.connected) await store.connected(row, false);
        }
        if (deferred) deny(503, "Participant reconciliation deferred");
    }

    async function event({ event, room }) {
        if (!["room_started", "room_finished", "participant_joined", "participant_left",
            "participant_connection_aborted"].includes(event) || !room?.name) return;
        const call = await store.byRoom(room.name);
        if (!call) return;
        const [current] = await rooms.listRooms([call.room_name]);
        await sync(call, current);
    }

    async function evictUserCalls(userId) {
        const pending = await store.pending();
        let deferred = false;
        for (const call of pending) {
            if (!call?.id || !call?.room_name) continue;
            const admitted = await store.participants(call.id);
            const entry = admitted.find(row => row.user_id === userId);
            if (!entry) continue;
            try {
                // Kick/revoke with +1s cutoff even if already absent or group removed from allowlist.
                await evict(call.room_name, userId, call.id, entry.membership_id, entry.authorized_at);
                await store.revoke(call.id, userId, entry.authorized_at);
            } catch {
                deferred = true;
            }
        }
        if (deferred) deny(503, "Participant eviction deferred");
    }

    async function sweep() {
        if (lifecycleRef?.drainPendingLifecycleEvents) {
            try { await lifecycleRef.drainPendingLifecycleEvents(); }
            catch { console.warn("Lifecycle drain deferred"); }
        }
        const pending = await store.pending();
        const live = await rooms.listRooms();
        const names = new Set(pending.map(c => c.room_name));
        for (const call of pending) {
            try { await sync(call, live.find(r => r.name === call.room_name)); }
            catch { console.warn("Call reconciliation deferred"); }
        }
        for (const room of live) {
            if (!room.name.startsWith("cu-") || names.has(room.name)) continue;
            const call = await store.byRoom(room.name);
            if (call?.status === "ended") await sync(call, room);
        }
    }
    // Serialize webhook and timer snapshots. Bound pending work during delivery bursts.
    let tail = Promise.resolve(), pendingJobs = 0;
    function enqueue(job) {
        if (pendingJobs >= 64) throw new CallError(503, "Reconciliation busy");
        pendingJobs++;
        const result = tail.then(job).finally(() => { pendingJobs--; });
        tail = result.catch(() => {});
        return result;
    }
    return {
        start,
        request,
        evictUserCalls: userId => enqueue(() => evictUserCalls(userId)),
        setLifecycle(next) { lifecycleRef = next ?? null; },
        event: payload => enqueue(() => event(payload)),
        sweep: async () => enqueue(sweep),
        drain: () => tail
    };
}
