// Windows native, isolated synthetic credentials and browser profile. No Group DB.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { RoomServiceClient, WebhookReceiver } from "livekit-server-sdk";
import { isolatedApp } from "./isolated-app.mjs";
import assert from "node:assert/strict";

if (!process.env.CHROME_BIN || !process.env.LIVEKIT_BIN) throw Error("Set CHROME_BIN and LIVEKIT_BIN");
const dir = mkdtempSync(join(tmpdir(), "cu-rtc-"));
const config = { key: randomUUID(), secret: randomBytes(32).toString("hex"),
    ttl: 60, url: "ws://127.0.0.1:17880" };
const lab = await isolatedApp(dir, config);
const { api, state, users } = lab;
const receiver = new WebhookReceiver(config.key, config.secret);
const events = new Set();
const hooks = createServer(async (req, res) => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    try {
        const event = await receiver.receive(body, req.headers.authorization);
        if (state.delayHooks) await delay(2500);
        const response = await fetch(lab.url + "/api/webhooks/livekit", {
            method: "POST", body, headers: { "content-type": "application/webhook+json", authorization: req.headers.authorization }
        });
        if (response.status !== 204) throw Error("Webhook");
        if (event.room?.name === state.call?.room_name) events.add(event.event);
        res.writeHead(204).end();
    } catch { res.writeHead(401).end(); }
});
hooks.listen(0, "127.0.0.1");
await once(hooks, "listening");
const path = join(dir, "local.yaml");
writeFileSync(path, `port: 17880
room:
  auto_create: false
bind_addresses: ["127.0.0.1"]
rtc:
  use_ice_lite: true
  node_ip: 127.0.0.1
  use_external_ip: false
  enable_loopback_candidate: true
  tcp_port: 0
  udp_port: 17882
  ips:
    includes: ["127.0.0.1/32"]
webhook:
  api_key: ${config.key}
  urls: ["http://127.0.0.1:${hooks.address().port}/api/webhooks/livekit"]
keys:
  ${config.key}: ${config.secret}
`);
const lk = spawn(process.env.LIVEKIT_BIN, ["--config", path], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
let denials = 0;
for (const stream of [lk.stdout, lk.stderr]) {
    stream.on("data", data => { denials += (data.toString().match(/no permission to publish track/g) || []).length; });
}
const rooms = new RoomServiceClient("http://127.0.0.1:17880", config.key, config.secret, {requestTimeout: 3});
import { runFlow } from "./run-flow.mjs";
try {
    for (let i = 0; i < 40; i++) {
        if (lk.exitCode !== null) throw Error("startup");
        try { await rooms.listRooms(); break; } catch { await delay(250); }
    }
    await runFlow({ dir, rooms, api, state, users, events });
    console.log("LiveKit server source denials", denials);
    assert.equal(denials, 2);
    console.log("REST-to-WebRTC checks passed");
} catch (error) {
    console.error("Smoke failed", error.name, error.code, error.stack?.match(/run-flow.mjs:[0-9]+/)?.[0]);
    process.exitCode = 1;
} finally {
    hooks.close();
    lk.kill();
    await lab.stop();
    await delay(1000);
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
}
