import express from "express";
import { RoomServiceClient, WebhookReceiver } from "livekit-server-sdk";
import { checkId } from "../grpc/peer.client.js";
import { checkUserStatus } from "../grpc/auth.client.js";
import { authenticate } from "../middleware/auth.middleware.js";
import { createCalls, CallError } from "./service.js";
import { store } from "./store.js";
import { createLifecycleHandler, createSupabaseLifecycleStore, setActiveLifecycleHandler } from "./lifecycle.js";
import db from "../config/supabase.js";

function parseAllowedGroupIds(raw) {
    if (raw === undefined) return null;
    if (typeof raw !== "string") throw new Error("Invalid LiveKit configuration");
    const trimmed = raw.trim();
    if (!trimmed) return new Set();
    const ids = new Set();
    for (const part of trimmed.split(",")) {
        const value = part.trim();
        if (!value) continue;
        try { ids.add(checkId(value).toLowerCase()); }
        catch { throw new Error("Invalid LiveKit configuration"); }
    }
    return ids;
}

function parseInternalUrl(rawInternal, fallbackWsUrl, isProd) {
    if (rawInternal === undefined || String(rawInternal).trim() === "") {
        return fallbackWsUrl.replace(/^ws/, "http");
    }
    const internal = String(rawInternal).trim();
    if (!URL.canParse(internal) || !/^https?:\/\//.test(internal) || /[\s?#\\]/.test(internal)) {
        throw new Error("Invalid LiveKit configuration");
    }
    const parsed = new URL(internal);
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/") {
        throw new Error("Invalid LiveKit configuration");
    }
    const isInternalOrLocal = ["localhost", "127.0.0.1", "[::1]", "livekit"].includes(parsed.hostname) ||
        /^[a-z0-9][a-z0-9-]*$/.test(parsed.hostname);
    if (parsed.protocol === "http:" && isProd && !isInternalOrLocal) {
        throw new Error("Invalid LiveKit configuration");
    }
    return internal;
}

export function configuration(env) {
    const enabled = env.LIVEKIT_ENABLED ?? "false";
    if (enabled === "false") return null;
    const { LIVEKIT_URL: url, LIVEKIT_API_KEY: key, LIVEKIT_API_SECRET: secret } = env;
    const ttl = Number(env.LIVEKIT_TOKEN_TTL_SECONDS ?? 60);
    const invalid = new Error("Invalid LiveKit configuration");
    if (enabled !== "true" || !URL.canParse(url) || !/^wss?:\/\//.test(url) || /[\s?#\\]/.test(url) || !key || !secret || secret.length < 32 ||
        /\s/.test(key + secret) || !Number.isInteger(ttl) || ttl < 1 || ttl > 300) throw invalid;
    const u = new URL(url);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    const isProd = env.NODE_ENV === "production";
    if (u.username || u.password || u.search || u.hash || u.pathname !== "/" ||
        !(u.protocol === "wss:" || (local && !isProd && u.protocol === "ws:"))) throw invalid;
    const internalUrl = parseInternalUrl(env.LIVEKIT_INTERNAL_URL, url, isProd);
    const allowedGroupIds = parseAllowedGroupIds(env.LIVEKIT_ALLOWED_GROUP_IDS);
    return { url, internalUrl, key, secret, ttl, allowedGroupIds };
}

function failure(res, error) {
    const known = error instanceof CallError;
    res.status(known ? error.status : 503).json({
        success: false, message: known ? error.message : "Calling temporarily unavailable"
    });
}

function uuid(value) {
    try { return checkId(value).toLowerCase(); }
    catch { throw new CallError(400, "Invalid identifier"); }
}

export function mountCalls(app, config, overrides = {}) {
    if (!config) return;
    const rooms = overrides.rooms ?? new RoomServiceClient(
        config.internalUrl ?? config.url.replace(/^ws/, "http"),
        config.key, config.secret, { requestTimeout: 5, failover: false }
    );
    const calls = createCalls({ store, statusOf: checkUserStatus, config, ...overrides, rooms });
    const lifecycleHandler = overrides.lifecycleHandler ?? createLifecycleHandler({
        lifecycleStore: overrides.lifecycleStore ?? createSupabaseLifecycleStore(db),
        statusOf: overrides.statusOf ?? checkUserStatus,
        evictUserCalls: calls.evictUserCalls
    });
    calls.setLifecycle(lifecycleHandler);
    if (!overrides.skipGlobalLifecycle) {
        setActiveLifecycleHandler(lifecycleHandler);
    }
    const receiver = new WebhookReceiver(config.key, config.secret);
    app.post("/api/webhooks/livekit", express.raw({
        type: ["application/webhook+json", "application/json"], limit: "256kb", inflate: false
    }), async (req, res) => {
        if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
        let event;
        try { event = await receiver.receive(req.body.toString("utf8"), req.headers.authorization); }
        catch { return res.sendStatus(401); }
        try { await calls.event(event); res.sendStatus(204); }
        catch { res.sendStatus(503); }
    });

    const router = express.Router({ mergeParams: true });
    router.use((req, res, next) => {
        res.set("Cache-Control", "no-store");
        if ((req.headers["transfer-encoding"] || Number(req.headers["content-length"]) > 0) &&
            !req.is("application/json")) return failure(res, new CallError(415, "Expected JSON"));
        next();
    }, authenticate, express.json({ limit: "4kb", inflate: false }));
    const handle = action => async (req, res) => {
        try {
            const group = uuid(req.params.groupId);
            const user = uuid(req.user.id);
            const id = req.params.callId && uuid(req.params.callId);
            const start = action === "start";
            const data = start ? await calls.start(group, user, req.body?.type)
                : await calls.request(action, group, user, id);
            res.status(start ? 201 : 200).json({ success: true, data });
        } catch (error) { failure(res, error); }
    };
    router.post("/", handle("start"));
    router.get("/active", handle("active"));
    router.get("/:callId", handle("details"));
    for (const action of ["join", "leave", "end"]) router.post("/:callId/" + action, handle(action));
    app.use("/api/groups/:groupId/calls", router);

    let timer, running;
    function tick() {
        running ??= calls.sweep().catch(() => console.warn("Call sweep deferred"))
            .finally(() => { running = null; });
    }
    app.locals.calls = {
        lifecycleHandler,
        evictUserCalls: calls.evictUserCalls,
        start() { if (timer) return; tick(); timer = setInterval(tick, 30000); timer.unref(); },
        async stop() { clearInterval(timer); timer = null; await running; await calls.drain(); }
    };
}
