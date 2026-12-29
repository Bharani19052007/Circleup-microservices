import { randomUUID, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RoomServiceClient } from "livekit-server-sdk";
import grpc from "@grpc/grpc-js";
import loader from "@grpc/proto-loader";
import { once } from "node:events";
import { CallError } from "../src/calls/service.js";

// Test process only. Real Group app/router and outbound TLS client, disposable providers.
export async function isolatedApp(dir, config) {
    const key = randomBytes(32).toString("hex");
    const cert = join(dir, "localhost.crt"), pem = join(dir, "localhost.key");
    execFileSync(process.env.OPENSSL_EXE || "openssl", [
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
        "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
        "-keyout", pem, "-out", cert
    ], { stdio: "ignore" });
    const users = [randomUUID(), randomUUID(), randomUUID()];
    const tokens = users.map(() => randomUUID());
    const group = randomUUID();
    const state = { active: true, member: true, flags: { VOICE_CALLS: true, VIDEO_CALLS: true } };
    // Process-local one-shot faults for the disposable browser lab only.
    const restore = [];
    for (const method of ["removeParticipant", "deleteRoom"]) {
        const original = RoomServiceClient.prototype[method];
        RoomServiceClient.prototype[method] = async function (...args) {
            if (state.fail === method) {
                state.fail = null;
                throw Error("Injected room error");
            }
            return original.apply(this, args);
        };
        restore.push(() => { RoomServiceClient.prototype[method] = original; });
    }
    const auth = new grpc.Server();
    const proto = loader.loadSync(fileURLToPath(new URL("../src/grpc/auth-status.proto", import.meta.url)),
        { keepCase: true });
    auth.addService(grpc.loadPackageDefinition(proto).circleup.auth.v1.AuthService.service, {
        CheckUserStatus(call, cb) {
            const get = name => call.metadata.get(name);
            if (get("x-service-name").join() !== "group-service" || get("x-service-key").join() !== key ||
                get("authorization").length) return cb({ code: grpc.status.UNAUTHENTICATED });
            const id = call.request.user_id;
            if (id === users[1] && state.outage) return cb({ code: grpc.status.UNAVAILABLE });
            cb(null, { exists: users.includes(id) && !(state.deleted && id === users[1]), active: id !== users[1] || state.active });
        }
    });
    const port = await new Promise((resolve, reject) => auth.bindAsync("127.0.0.1:0",
        grpc.ServerCredentials.createSsl(null, [{ private_key: readFileSync(pem), cert_chain: readFileSync(cert) }], false),
        (err, value) => err ? reject(err) : resolve(value)));
    Object.assign(process.env, {
        AUTH_GRPC_HOST: "localhost", AUTH_GRPC_PORT: String(port), AUTH_GRPC_CA_PATH: cert,
        GROUP_TO_AUTH_GRPC_KEY: key, NODE_ENV: "test", LIVEKIT_ENABLED: "true",
        LIVEKIT_API_KEY: config.key, LIVEKIT_API_SECRET: config.secret, LIVEKIT_URL: config.url,
        LIVEKIT_TOKEN_TTL_SECONDS: String(config.ttl), SUPABASE_SCHEMA: "group_service",
        SUPABASE_URL: "http://127.0.0.1:1", AUTH_SUPABASE_URL: "http://127.0.0.1:1",
        SUPABASE_SECRET_KEY: randomUUID(), AUTH_SUPABASE_PUBLISHABLE_KEY: randomUUID()
    });
    const { default: app } = await import("../src/app.js");
    const { store } = await import("../src/calls/store.js");
    const { closePeers } = await import("../src/grpc/peer.client.js");
    const { default: verifier } = await import("../src/config/supabaseAuth.js");
    verifier.auth.getUser = async token => ({ data: { user: { id: users[tokens.indexOf(token)] } } });
    const admissions = new Map();
    Object.assign(store, {
        async member(g, u) {
            if (g !== group || u === users[2] || (!state.member && u === users[1])) return null;
            return { id: u === users[1] ? state.generation ?? u : u, role: u === users[0] ? "OWNER" : "MEMBER" };
        },
        flags: async () => state.flags,
        async reserve(row) {
            if (state.call && state.call.status !== "ended") throw new CallError(409, "Conflict");
            admissions.clear();
            return state.call = { ...row, id: randomUUID(), status: "creating", created_at: new Date().toISOString() };
        },
        async transition(old, status, fields) {
            if (old !== state.call) throw new CallError(409, "Conflict");
            return state.call = { ...old, status, ...fields };
        },
        find: async (g, id) => g === group && (id ? id === state.call?.id : state.call?.status === "active") ? state.call : null,
        byRoom: async name => state.call?.room_name === name ? state.call : null,
        pending: async () => state.call && state.call.status !== "ended" ? [state.call] : [],
        participants: async () => [...admissions.values()],
        async admit(call_id, user_id, membership_id) {
            admissions.set(user_id, { call_id, user_id, membership_id, connected: false });
        },
        async connected(row, value) { row.connected = value; },
        async revoke(_, user) { if (admissions.has(user)) admissions.get(user).revoked = true; },
        async disconnectAll() { admissions.clear(); }
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port;
    async function api(actor, path, type) {
        const res = await fetch(url + "/api/groups/" + group + "/calls" + path, {
            method: path === "/active" || /^\/[a-f0-9-]+$/.test(path) ? "GET" : "POST",
            headers: { authorization: "Bearer " + tokens[actor], "content-type": "application/json" },
            body: type ? JSON.stringify({ type, user_id: users[0] }) : undefined
        });
        if (res.headers.get("cache-control") !== "no-store") throw Error("cache");
        return { status: res.status, data: (await res.json()).data };
    }
    return { state, users, api, url, async stop() {
        server.close();
        await app.locals.calls.stop();
        closePeers();
        auth.forceShutdown();
        restore.forEach(reset => reset());
    } };
}
