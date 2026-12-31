import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import {
    validateOAuthRedirectUrl,
    sanitizeHttpsAvatarUrl,
    getOAuthPublicConfig,
    resetOAuthConfigCache,
    hasPasswordProvider,
    completeGoogleOAuthLogin
} from "../src/services/oauth.service.js";
import { changePasswordController } from "../src/controllers/auth.controller.js";
import { createApp } from "../src/app.js";
import { createAuthRouter } from "../src/routes/auth.routes.js";

function createMockDb({ authUser = null, authError = null, profiles = [], insertErrorOnce = null } = {}) {
    const store = profiles.map((p) => ({ ...p }));
    const signOuts = [];
    let failInsert = insertErrorOnce;

    function matchRow(row, filters) {
        return filters.every(([op, col, val]) => {
            if (op === "eq") return row[col] === val;
            if (op === "neq") return row[col] !== val;
            if (op === "ilike") {
                const escaped = String(val)
                    .replace(/([.+*?^${}()|[\]\\])/g, "\\$1")
                    .replace(/\\%/g, "%")
                    .replace(/\\_/g, "_");
                return new RegExp(`^${escaped}$`, "i").test(String(row[col] ?? ""));
            }
            return true;
        });
    }

    const dbClient = {
        signOuts,
        store,
        auth: {
            async getUser(token) {
                if (authError) return { data: { user: null }, error: authError };
                if (!token || !authUser) return { data: { user: null }, error: { status: 401, code: "bad_jwt" } };
                return { data: { user: authUser }, error: null };
            },
            admin: {
                async signOut(token, scope) {
                    signOuts.push({ token, scope });
                    return { data: {}, error: null };
                }
            }
        },
        from(table) {
            assert.equal(table, "profiles");
            const state = { filters: [], mode: "select", payload: null, lim: Infinity };
            const builder = {
                select() { return builder; },
                eq(col, val) { state.filters.push(["eq", col, val]); return builder; },
                neq(col, val) { state.filters.push(["neq", col, val]); return builder; },
                ilike(col, val) { state.filters.push(["ilike", col, val]); return builder; },
                limit(n) { state.lim = n; return builder; },
                insert(payload) { state.mode = "insert"; state.payload = payload; return builder; },
                update(payload) { state.mode = "update"; state.payload = payload; return builder; },
                async maybeSingle() {
                    const rows = store.filter((r) => matchRow(r, state.filters)).slice(0, state.lim);
                    return { data: rows[0] ? { ...rows[0] } : null, error: null };
                },
                async single() {
                    if (state.mode === "insert") {
                        if (failInsert) {
                            const err = failInsert;
                            failInsert = null;
                            return { data: null, error: err };
                        }
                        if (store.some((r) => r.id === state.payload.id)) {
                            return { data: null, error: { code: "23505" } };
                        }
                        const row = { username: null, bio: null, created_at: new Date().toISOString(), ...state.payload };
                        store.push(row);
                        return { data: { ...row }, error: null };
                    }
                    if (state.mode === "update") {
                        const row = store.find((r) => matchRow(r, state.filters));
                        if (!row) return { data: null, error: { code: "PGRST116" } };
                        Object.assign(row, state.payload);
                        return { data: { ...row }, error: null };
                    }
                    const row = store.find((r) => matchRow(r, state.filters));
                    return { data: row ? { ...row } : null, error: null };
                },
                then(resolve, reject) {
                    const rows = store.filter((r) => matchRow(r, state.filters)).slice(0, state.lim).map((r) => ({ ...r }));
                    return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
                }
            };
            return builder;
        }
    };
    return dbClient;
}

function makeGoogleUser(overrides = {}) {
    return {
        id: randomUUID(),
        email: "alice@example.com",
        email_confirmed_at: "2026-12-30T00:00:00.000Z",
        app_metadata: { provider: "google", providers: ["google"] },
        user_metadata: {
            full_name: "Alice Example",
            avatar_url: "https://lh3.googleusercontent.com/a/avatar123",
            role: "admin" // attacker-controlled metadata must NEVER grant admin
        },
        identities: [
            {
                provider: "google",
                identity_data: {
                    email: "alice@example.com",
                    email_verified: true,
                    full_name: "Alice Example",
                    avatar_url: "https://lh3.googleusercontent.com/a/avatar123"
                }
            }
        ],
        ...overrides
    };
}

test("First-time Google user provisions default non-admin profile and sanitizes metadata", async () => {
    const user = makeGoogleUser();
    const db = createMockDb({ authUser: user });
    const res = await completeGoogleOAuthLogin("valid-token", { dbClient: db });
    assert.equal(res.is_new_user, true);
    assert.equal(res.profile.id, user.id);
    assert.equal(res.profile.role, "user");
    assert.equal(res.profile.status, "active");
    assert.equal(res.profile.full_name, "Alice Example");
    assert.equal(res.profile.avatar_url, "https://lh3.googleusercontent.com/a/avatar123");
    assert.deepEqual(res.auth_providers, ["google"]);
    assert.equal(res.has_password, false);
    assert.equal(hasPasswordProvider(user), false);
    assert.equal(db.store.length, 1);

    // Unsafe avatar schemes rejected
    assert.equal(sanitizeHttpsAvatarUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeHttpsAvatarUrl("http://insecure.example/a.png"), null);
    assert.equal(sanitizeHttpsAvatarUrl("data:image/png;base64,abc"), null);
});

test("Returning Google user reuses profile without duplicate creation or overwriting role/custom fields", async () => {
    const user = makeGoogleUser({
        app_metadata: { provider: "email", providers: ["email", "google"] },
        identities: [
            { provider: "email", identity_data: { email: "alice@example.com" } },
            { provider: "google", identity_data: { email: "alice@example.com", email_verified: true, full_name: "Google Name", avatar_url: "https://lh3.googleusercontent.com/new" } }
        ]
    });
    const db = createMockDb({
        authUser: user,
        profiles: [{
            id: user.id,
            email: "alice@example.com",
            role: "admin",
            status: "active",
            full_name: "Custom Admin Name",
            username: "alice",
            bio: "Bio",
            avatar_url: "https://example.com/custom.png"
        }]
    });
    const res = await completeGoogleOAuthLogin("valid-token", { dbClient: db });
    assert.equal(res.is_new_user, false);
    assert.equal(res.profile.role, "admin");
    assert.equal(res.profile.full_name, "Custom Admin Name");
    assert.equal(res.profile.avatar_url, "https://example.com/custom.png");
    assert.deepEqual(res.auth_providers, ["email", "google"]);
    assert.equal(res.has_password, true);
    assert.equal(hasPasswordProvider(user), true);
    assert.equal(db.store.length, 1);
});

test("Verified identity linkage backfills blank name/avatar and handles concurrent 23505 race", async () => {
    const user = makeGoogleUser();
    const db = createMockDb({
        authUser: user,
        profiles: [{ id: user.id, email: "alice@example.com", role: "user", status: "active", full_name: null, avatar_url: null }],
        insertErrorOnce: null
    });
    const res = await completeGoogleOAuthLogin("valid-token", { dbClient: db });
    assert.equal(res.is_new_user, false);
    assert.equal(res.profile.full_name, "Alice Example");
    assert.equal(res.profile.avatar_url, "https://lh3.googleusercontent.com/a/avatar123");

    const raceDb = createMockDb({
        authUser: user,
        profiles: [],
        insertErrorOnce: { code: "23505" }
    });
    raceDb.store.push({ id: user.id, email: "alice@example.com", role: "user", status: "active", full_name: "Alice Example", avatar_url: null });
    const raceRes = await completeGoogleOAuthLogin("valid-token", { dbClient: raceDb });
    assert.equal(raceRes.is_new_user, false);
    assert.equal(raceRes.profile.id, user.id);
});

test("Rejects cross-account email conflict, unverified email, non-Google provider, and invalid tokens", async () => {
    const user = makeGoogleUser({ email: "alice_bob@example.com" });
    const conflictDb = createMockDb({
        authUser: user,
        profiles: [{ id: randomUUID(), email: "alice_bob@example.com", role: "user", status: "active" }]
    });
    await assert.rejects(() => completeGoogleOAuthLogin("tok", { dbClient: conflictDb }), { code: "IDENTITY_CONFLICT", statusCode: 409 });
    assert.equal(conflictDb.signOuts.length, 1);

    const unverifiedUser = makeGoogleUser({
        email_confirmed_at: null,
        confirmed_at: null,
        identities: [{ provider: "google", identity_data: { email: "alice@example.com", email_verified: false } }]
    });
    const unvDb = createMockDb({ authUser: unverifiedUser });
    await assert.rejects(() => completeGoogleOAuthLogin("tok", { dbClient: unvDb }), { code: "EMAIL_NOT_VERIFIED", statusCode: 403 });

    const emailOnlyUser = makeGoogleUser({
        app_metadata: { provider: "email", providers: ["email"] },
        identities: [{ provider: "email", identity_data: { email: "alice@example.com" } }]
    });
    await assert.rejects(() => completeGoogleOAuthLogin("tok", { dbClient: createMockDb({ authUser: emailOnlyUser }) }), { code: "OAUTH_PROVIDER_REQUIRED", statusCode: 403 });

    await assert.rejects(() => completeGoogleOAuthLogin("", { dbClient: createMockDb() }), { code: "INVALID_TOKEN", statusCode: 401 });
    await assert.rejects(() => completeGoogleOAuthLogin("expired", { dbClient: createMockDb({ authError: { status: 401, code: "bad_jwt" } }) }), { code: "UNAUTHORIZED", statusCode: 401 });
});

test("Blocks suspended and deleted accounts (and user_banned) with local sign-out", async () => {
    const user = makeGoogleUser();
    const suspDb = createMockDb({
        authUser: user,
        profiles: [{ id: user.id, email: user.email, role: "user", status: "suspended" }]
    });
    await assert.rejects(() => completeGoogleOAuthLogin("tok", { dbClient: suspDb }), { code: "ACCOUNT_SUSPENDED", statusCode: 403 });
    assert.equal(suspDb.signOuts.length, 1);

    const delDb = createMockDb({
        authUser: user,
        profiles: [{ id: user.id, email: user.email, role: "user", status: "deleted" }]
    });
    await assert.rejects(() => completeGoogleOAuthLogin("tok", { dbClient: delDb }), { code: "ACCOUNT_DELETED", statusCode: 403 });
    assert.equal(delDb.signOuts.length, 1);

    const bannedDb = createMockDb({ authError: { code: "user_banned" } });
    await assert.rejects(() => completeGoogleOAuthLogin("tok", { dbClient: bannedDb }), { code: "ACCOUNT_SUSPENDED", statusCode: 403 });
});

test("Validates OAuth redirect allowlist strictly and serves public config fail-closed with zero secrets", async () => {
    const devEnv = {
        NODE_ENV: "development",
        FRONTEND_ORIGIN: "http://localhost:5173",
        CORS_ORIGIN: "http://localhost:5173,http://127.0.0.1:5173",
        SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_PUBLISHABLE_KEY: "pub_anon_example",
        SUPABASE_SERVICE_ROLE_KEY: "NEVER_EXPOSE_SERVICE_ROLE"
    };
    assert.equal(validateOAuthRedirectUrl("http://localhost:5173/auth/callback", devEnv), "http://localhost:5173/auth/callback");
    assert.throws(() => validateOAuthRedirectUrl("https://evil.example/auth/callback", devEnv), { code: "INVALID_REDIRECT_URL" });
    assert.throws(() => validateOAuthRedirectUrl("http://localhost:5173/wrong", devEnv), { code: "INVALID_REDIRECT_URL" });
    assert.throws(() => validateOAuthRedirectUrl("http://localhost:5173/auth/callback?next=https://evil.example", devEnv), { code: "INVALID_REDIRECT_URL" });
    assert.throws(() => validateOAuthRedirectUrl("http://app.circleup.example/auth/callback", { NODE_ENV: "production", OAUTH_ALLOWED_REDIRECT_URLS: "http://app.circleup.example/auth/callback" }), { code: "INVALID_REDIRECT_URL" });

    resetOAuthConfigCache();
    const cfgOk = await getOAuthPublicConfig({
        env: devEnv,
        skipCache: true,
        fetchImpl: async () => ({ ok: true, json: async () => ({ external: { google: true } }) })
    });
    assert.equal(cfgOk.googleEnabled, true);
    assert.equal(JSON.stringify(cfgOk).includes("NEVER_EXPOSE_SERVICE_ROLE"), false);

    resetOAuthConfigCache();
    const cfgDown = await getOAuthPublicConfig({
        env: devEnv,
        skipCache: true,
        fetchImpl: async () => { throw new Error("network down"); }
    });
    assert.equal(cfgDown.googleEnabled, false);

    // Express router smoke check: missing Bearer rejected with 401
    const app = createApp({
        authRouter: createAuthRouter({
            getOAuthConfig: async (_req, res) => res.status(200).json({ success: true, data: cfgOk })
        })
    });
    const srv = app.listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    try {
        const port = srv.address().port;
        const cRes = await fetch(`http://127.0.0.1:${port}/api/auth/oauth/config`);
        assert.equal(cRes.status, 200);
        const pRes = await fetch(`http://127.0.0.1:${port}/api/auth/oauth/complete`, { method: "POST" });
        assert.equal(pRes.status, 401);
    } finally {
        srv.close();
    }
});

test("OAuth config does not cache transient errors or non-OK responses and caches valid responses", async () => {
    const env = {
        NODE_ENV: "production",
        OAUTH_REDIRECT_URL: "http://localhost:5173/auth/callback",
        OAUTH_ALLOWED_REDIRECT_URLS: "http://localhost:5173/auth/callback,http://127.0.0.1:5173/auth/callback",
        SUPABASE_URL: "https://example.supabase.co",
        SUPABASE_PUBLISHABLE_KEY: "pub_anon_example"
    };

    resetOAuthConfigCache();
    let calls = 0;
    const timeoutFetch = async (_url, opts) => {
        calls += 1;
        assert.ok(opts?.signal, "fetch should pass AbortSignal timeout");
        if (calls === 1) throw new Error("timeout");
        if (calls === 2) return { ok: false, status: 503, json: async () => ({}) };
        return { ok: true, json: async () => ({ external: { google: true } }) };
    };

    // Call 1: transient timeout fails closed and must NOT poison cache.
    const r1 = await getOAuthPublicConfig({ env, fetchImpl: timeoutFetch, timeoutMs: 10000 });
    assert.equal(r1.googleEnabled, false);
    assert.equal(calls, 1);

    // Call 2: HTTP 503 fails closed and must NOT poison cache.
    const r2 = await getOAuthPublicConfig({ env, fetchImpl: timeoutFetch, timeoutMs: 10000 });
    assert.equal(r2.googleEnabled, false);
    assert.equal(calls, 2);

    // Call 3: upstream recovered -> immediately returns googleEnabled: true.
    const r3 = await getOAuthPublicConfig({ env, fetchImpl: timeoutFetch, timeoutMs: 10000 });
    assert.equal(r3.googleEnabled, true);
    assert.equal(calls, 3);

    // Call 4: valid result IS served from 60s cache (no extra fetch).
    const r4 = await getOAuthPublicConfig({ env, fetchImpl: timeoutFetch, timeoutMs: 10000 });
    assert.equal(r4.googleEnabled, true);
    assert.equal(calls, 3);
});

test("changePasswordController rejects Google-only accounts clearly with PASSWORD_LOGIN_NOT_ENABLED", async () => {
    let statusCode = 0;
    let payload = null;
    const req = {
        user: {
            id: randomUUID(),
            email: "googleonly@example.com",
            app_metadata: { provider: "google", providers: ["google"] },
            identities: [{ provider: "google" }]
        },
        body: { current_password: "not-applicable-password", new_password: "NewStrongPassword123!" }
    };
    const res = {
        status(code) { statusCode = code; return res; },
        json(body) { payload = body; return res; }
    };
    await changePasswordController(req, res);
    assert.equal(statusCode, 400);
    assert.equal(payload?.code, "PASSWORD_LOGIN_NOT_ENABLED");
    assert.match(payload?.message || "", /Google/i);
});
