import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

async function browser(dir, params, check, invalidate) {
    const sdk = readFileSync(new URL("../node_modules/livekit-client/dist/livekit-client.umd.js", import.meta.url));
    const script = readFileSync(new URL("./media-check.js", import.meta.url), "utf8");
    const nonce = randomUUID();
    let result, disconnected = false;
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        if (req.url === "/sdk.js") return res.end(sdk);
        if (req.url === "/" + nonce) {
            res.setHeader("Content-Type", "text/html");
            return res.end('<body><script src="/sdk.js"></script><script>' + script +
                "\ncheckMedia(" + JSON.stringify(params) + ")</script>");
        }
        if (req.url === "/invalidate" && invalidate && req.method === "POST") {
            try {
                await invalidate();
                return res.writeHead(204).end();
            } catch { return res.writeHead(500).end(); }
        }
        if (req.url === "/disconnected") disconnected = true;
        if (req.url === "/result") {
            let body = "";
            for await (const chunk of req) body += chunk;
            result = JSON.parse(body);
        }
        res.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const chrome = spawn(process.env.CHROME_BIN, ["--headless=new", "--disable-background-networking",
        "--allow-loopback-in-peer-connection", "--disable-features=WebRtcHideLocalIpsWithMdns",
        "--no-first-run", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
        "--autoplay-policy=no-user-gesture-required", "--user-data-dir=" + join(dir, nonce),
        "http://127.0.0.1:" + server.address().port + "/" + nonce], { windowsHide: true, stdio: "ignore" });
    try {
        for (let i = 0; i < 720 && !result; i++) await delay(250);
        assert.ok(result);
        await check(result);
        if (!params.replay) {
            for (let i = 0; i < 50 && !disconnected; i++) await delay(100);
            assert.ok(disconnected);
            console.log(params.type, "both browser clients disconnected");
        }
    } finally {
        chrome.kill();
        server.close();
    }
}

export async function runFlow({ dir, rooms, api, state, users, events }) {
    const path = action => "/" + state.call.id + "/" + action;
    const join = actor => api(actor, path("join"));
    const end = async () => {
        const res = await api(0, path("end"));
        assert.equal(res.status, 200);
        assert.equal(state.call.status, "ended");
        assert.equal((await rooms.listRooms([state.call.room_name])).length, 0);
    };
    for (const voice of [false, true]) for (const video of [false, true]) {
        state.flags = { VOICE_CALLS: voice, VIDEO_CALLS: video };
        for (const type of ["voice", "video"]) {
            const permitted = voice && (type === "voice" || video);
            assert.equal((await api(1, "", type)).status, permitted ? 201 : 403);
            if (permitted) await end();
        }
    }
    const race = await Promise.all([api(0, "", "voice"), api(1, "", "voice")]);
    assert.deepEqual(race.map(r => r.status).sort(), [201, 409]);
    await end();
    console.log("REST feature matrix and competing starts passed");
    for (const type of ["voice", "video"]) {
        events.clear();
        const start = await api(1, "", type);
        assert.equal(start.status, 201);
        assert.equal(state.call.created_by, users[1]);
        assert.equal(start.data.can_end, false);
        assert.equal((await api(0, "/active")).data.can_end, true);
        assert.equal((await api(1, "/" + state.call.id)).status, 200);
        assert.equal((await api(1, "", type)).status, 409);
        assert.equal((await api(2, "/active")).status, 403);
        assert.equal((await join(2)).status, 403);
        assert.equal((await api(1, path("end"))).status, 403);
        const grants = await Promise.all([0, 1].map(async actor => {
            const response = await join(actor);
            assert.equal(response.status, 200);
            return response.data;
        }));
        await browser(dir, { grants, type }, async result => {
            console.log(type, JSON.stringify(result));
            assert.ok(!result.failure && result.audio.every(n => n > 0));
            const peers = await rooms.listParticipants(state.call.room_name);
            assert.equal(peers.length, 2);
            assert.ok(peers.every(p => p.tracks.length === (type === "voice" ? 1 : 2)));
            if (type === "voice") {
                assert.deepEqual(result.sent, [1, 3]);
                assert.equal(result.denied.length, 2);
                assert.ok(result.denied.every(Boolean));
                assert.equal(result.remoteVideo, 0);
                assert.equal((await api(1, path("leave"))).status, 200);
                assert.equal((await rooms.listParticipants(state.call.room_name)).length, 1);
                assert.equal(state.call.status, "active");
            } else assert.ok(result.video.every(n => n > 0));
            await end();
        });
        const required = ["room_started", "participant_joined", "participant_left", "room_finished"];
        for (let i = 0; i < 50 && !required.every(e => events.has(e)); i++) await delay(200);
        console.log(type, "verified webhook types", required.filter(e => events.has(e)).length);
        assert.ok(required.every(e => events.has(e)));
    }
    for (const reason of ["leave", "membership", "rejoin", "suspension", "deleted", "feature",
        "videoFeature", "end", "group", "outage", "delayed", "refreshed", "failedKick", "failedDelete", "duplicate", "expiry"]) {
        assert.equal((await api(1, "", reason === "videoFeature" ? "video" : "voice")).status, 201);
        const grants = [(await join(0)).data, (await join(1)).data];
        const invalidate = async () => {
            assert.equal((await rooms.listParticipants(state.call.room_name)).length, 2);
            if (reason === "leave") assert.equal((await api(1, path("leave"))).status, 200);
            if (reason === "failedKick" || reason === "failedDelete") {
                const kick = reason === "failedKick";
                state.fail = kick ? "removeParticipant" : "deleteRoom";
                assert.equal((await api(kick ? 1 : 0, path(kick ? "leave" : "end"))).status, 503);
                assert.equal(state.fail, null);
                return;
            }
            if (reason === "membership") state.member = false;
            if (reason === "rejoin") {
                state.member = false;
                assert.equal((await join(1)).status, 403);
                state.member = true;
                state.generation = randomUUID();
                assert.equal((await join(1)).status, 200);
            }
            if (["delayed", "refreshed"].includes(reason)) state.delayHooks = true;
            if (["suspension", "delayed", "refreshed"].includes(reason)) state.active = false;
            if (reason === "deleted") state.deleted = true;
            if (reason === "outage") state.outage = true;
            if (reason === "feature") state.flags.VOICE_CALLS = false;
            if (reason === "videoFeature") state.flags.VIDEO_CALLS = false;
            if (reason === "group") state.call.group_id = null;
            if (reason === "end") await end();
            if (!["leave", "rejoin", "duplicate", "expiry"].includes(reason))
                assert.ok((reason === "outage" ? [503] : [403, 404, 409]).includes((await join(1)).status));
        };
        await browser(dir, { grants, replay: reason }, async result => {
            console.log("Replay", reason, JSON.stringify(result));
            assert.ok(result.originalConnected && !result.failure && result.attempts.length);
            for (const a of result.attempts) {
                assert.ok(a.accepted || a.error === "ConnectionError");
                if (reason !== "duplicate" && !a.earlyExpiry) assert.ok(!a.stillConnected);
                if (reason === "end" || (reason === "expiry" && !a.earlyExpiry)) assert.ok(!a.accepted);
            }
            if (reason === "duplicate") assert.ok(result.resumed && result.reconnected && result.originalReplaced);
            if (reason === "failedDelete") assert.equal(state.call.status, "ended");
            if (reason === "delayed") assert.ok(result.attempts.every(a => !a.peerRx && !a.retryRx));
            if (reason === "end") assert.equal((await rooms.listRooms([state.call.room_name])).length, 0);
        }, invalidate);
        state.active = state.member = state.flags.VOICE_CALLS = state.flags.VIDEO_CALLS = true;
        state.outage = state.deleted = state.delayHooks = false;
        if (reason === "group") assert.equal(state.call.status, "ended");
        if (state.call.status !== "ended") await end();
    }
}
