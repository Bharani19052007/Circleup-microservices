async function waitForMedia(client) {
    for (let i = 0; i < 200; i++) {
        const p = client.localParticipant.permissions;
        if (p?.canPublish && p.canSubscribe) return;
        if (client.state === "disconnected") break;
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error("Media authorization unavailable");
}
// Loaded only by local-smoke.mjs into an ephemeral Chrome profile.
async function checkMedia({ grants, type, replay }) {
    LivekitClient.setLogLevel("silent");
    if (replay) return replayProbe(grants, replay);
    const { Room, RoomEvent, Track, createLocalVideoTrack } = LivekitClient;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const clients = [];
    const report = { audio: [], video: [], denied: [], sent: [], remoteVideo: 0 };
    const send = () => fetch("/result", { method: "POST", body: JSON.stringify(report) });
    try {
        for (const grant of grants) {
            const room = new Room();
            clients.push(room);
            room.on(RoomEvent.TrackSubscribed, track => {
                if (track.kind === "video") report.remoteVideo++;
                document.body.appendChild(track.attach());
            });
            await room.connect(grant.url, grant.token, { maxRetries: 0, rtcConfig: { iceServers: [] } });
            await waitForMedia(room);
            await room.localParticipant.setMicrophoneEnabled(true);
            if (type === "video") await room.localParticipant.setCameraEnabled(true);
        }
        if (type === "voice") {
            // The normal browser SDK rejects locally before sending. Exercise the SFU
            // with synthetic camera frames labelled as camera and screen in separate requests.
            const participant = clients[0].localParticipant;
            const signal = clients[0].engine.client;
            const sendTrack = signal.sendAddTrack.bind(signal);
            signal.sendAddTrack = req => {
                report.sent.push(req.source);
                return sendTrack(req);
            };
            const preflight = participant.hasPermissionsToPublish;
            participant.hasPermissionsToPublish = () => true;
            try {
                for (const source of [Track.Source.Camera, Track.Source.ScreenShare]) {
                    const track = await createLocalVideoTrack();
                    track.source = source;
                    try {
                        await participant.publishTrack(track, { source });
                        report.denied.push(false);
                    } catch (err) {
                        report.denied.push({ name: err.name, code: err.code, status: err.status,
                            timeout: /timeout|timed out/i.test(err.message) });
                    } finally { track.stop(); }
                }
            } finally {
                participant.hasPermissionsToPublish = preflight;
                signal.sendAddTrack = sendTrack;
            }
        }
        for (let attempt = 0; attempt < 30; attempt++) {
            report.audio = [0, 0];
            report.video = [0, 0];
            for (const [i, room] of clients.entries()) {
                for (const p of room.remoteParticipants.values()) {
                    for (const pub of p.trackPublications.values()) {
                        if (!pub.track?.receiver) continue;
                        const stats = await pub.track.receiver.getStats();
                        stats.forEach(s => {
                            if (s.type !== "inbound-rtp") return;
                            if (s.kind === "audio") report.audio[i] += s.totalSamplesReceived || 0;
                            if (s.kind === "video") report.video[i] += s.framesDecoded || 0;
                        });
                    }
                }
            }
            if (report.audio.every(Boolean) && (type === "voice" || report.video.every(Boolean))) break;
            await wait(500);
        }
        const interval = setInterval(() => {
            if (clients.every(room => room.state === "disconnected")) {
                clearInterval(interval);
                fetch("/disconnected", { method: "POST" });
            }
        }, 100);
    } catch (error) {
        report.failure = error.name;
    }
    await send();
}

async function replayProbe([owner, member], reason) {
    const { Room, RoomEvent } = LivekitClient;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const report = { attempts: [] };
    const options = { maxRetries: 0, rtcConfig: { iceServers: [] } };
    let refreshed;
    const open = async grant => {
        const client = new Room();
        if (grant === member && reason === "refreshed") {
            client.engine.on("tokenRefreshed", value => { if (value !== grant.token) refreshed = value; });
        }
        await client.connect(grant.url, grant.token, options);
        await waitForMedia(client);
        return client;
    };
    try {
        const peer = await open(owner);
        await peer.localParticipant.setMicrophoneEnabled(true);
        const original = await open(member);
        report.originalConnected = true;
        if (reason === "duplicate") {
            original.on(RoomEvent.SignalReconnecting, () => report.reconnecting = true);
            original.on(RoomEvent.Reconnected, () => report.reconnected = true);
            original.on(RoomEvent.SignalConnected, () => report.signalConnected = true);
            await original.simulateScenario("signal-reconnect");
            await wait(3000);
            report.resumed = original.state === "connected";
        }
        if (reason === "refreshed") {
            await wait(1500);
            report.refreshObserved = !!refreshed;
            if (!refreshed) throw Error("Refresh unavailable");
        }
        if (!(await fetch("/invalidate", { method: "POST" })).ok) throw Error("invalidate");
        if (reason === "expiry") {
            await wait((member.ttl_seconds + 3) * 1000);
            report.pastExpiry = original.state === "connected";
        }
        if (reason !== "duplicate") await original.disconnect();
        await wait(350);
        let attempt;
        // Original member never publishes. Any microphone received by owner is from a retry.
        function monitor(room, key) {
            room.on(RoomEvent.TrackSubscribed, track => {
                if (!attempt || track.kind !== "audio") return;
                const sample = attempt;
                const receiver = track.receiver;
                document.body.appendChild(track.attach());
                const timer = setInterval(async () => {
                    if (attempt !== sample || room.state === "disconnected") clearInterval(timer);
                    try {
                        (await receiver.getStats()).forEach(stat => {
                            if (stat.type === "inbound-rtp" && stat.kind === "audio")
                                sample[key] = Math.max(sample[key], stat.totalSamplesReceived || 0);
                        });
                    } catch { clearInterval(timer); }
                }, 25);
            });
        }
        monitor(peer, "peerRx");
        for (let i = 0; i < (["leave", "expiry"].includes(reason) ? 2 : 1); i++) {
            const retry = new Room();
            monitor(retry, "retryRx");
            attempt = { retryRx: 0, peerRx: 0 };
            if (reason === "expiry" && !i) attempt.earlyExpiry = true;
            if (reason === "expiry" && i) await wait(65000);
            report.attempts.push(attempt);
            try {
                await retry.connect(member.url, refreshed ?? member.token, options);
                attempt.accepted = true;
                const current = attempt;
                waitForMedia(retry).then(() => retry.localParticipant.setMicrophoneEnabled(true)).then(() => current.published = true, () => {});
                for (let j = 0; j < 160 && retry.state === "connected"; j++) await wait(25);
                attempt.stillConnected = retry.state === "connected";
            } catch (error) { attempt.error = error.name; }
            await retry.disconnect();
            await wait(300);
        }
        report.originalReplaced = original.state === "disconnected";
    } catch (error) { report.failure = error.name; }
    await fetch("/result", { method: "POST", body: JSON.stringify(report) });
}
