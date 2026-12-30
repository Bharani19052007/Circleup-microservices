import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.NODE_ENV = "test";
process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";

const toUrl = (p) => pathToFileURL(p).href;
const { createApp } = await import(toUrl(`${SERVICE_DIR}/src/app.js`));
const { createRateLimiter } = await import(toUrl(`${SERVICE_DIR}/src/middleware/rateLimit.js`));
const {
    resetUserPassword,
    extractJwtAmrMethods,
    getPasswordResetRedirectUrl
} = await import(toUrl(`${SERVICE_DIR}/src/services/auth.service.js`));
const authorizeAccountAction = (await import(toUrl(`${SERVICE_DIR}/src/middleware/authorizeAccountAction.js`))).default;

function makeJwt(payload) {
    const h = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${h}.${p}.sig`;
}

async function withServer(app, fn) {
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    try {
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

test("Auth REST enforces Helmet headers, fail-closed CORS, sanitized x-request-id, and 400 on malformed JSON", async () => {
    const app = createApp({ allowedOrigins: ["https://app.circleup.test"] });

    await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/auth/test`, {
            headers: {
                Origin: "https://evil.example",
                "x-request-id": "bad id with spaces!@#"
            }
        });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("x-content-type-options"), "nosniff");
        assert.equal(res.headers.get("x-powered-by"), null);
        assert.equal(res.headers.get("access-control-allow-origin"), null);
        assert.match(res.headers.get("x-request-id"), /^[0-9a-f-]{36}$/i);

        const allowedCors = await fetch(`${baseUrl}/api/auth/test`, {
            headers: { Origin: "https://app.circleup.test" }
        });
        assert.equal(allowedCors.headers.get("access-control-allow-origin"), "https://app.circleup.test");

        const badJson = await fetch(`${baseUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{broken"
        });
        assert.equal(badJson.status, 400);
        const body = await badJson.json();
        assert.equal(body.success, false);
        assert.equal(body.message, "Invalid JSON request body");
    });
});

test("Auth REST validates missing/malformed request bodies without returning 500", async () => {
    const app = createApp();

    await withServer(app, async (baseUrl) => {
        for (const [route, payload] of [
            ["/api/auth/register", { email: "bad", password: "short" }],
            ["/api/auth/login", { email: "not-an-email", password: "" }],
            ["/api/auth/forgot-password", { email: ["array"] }],
            ["/api/auth/refresh", { refresh_token: "" }],
            ["/api/auth/reset-password", { access_token: "a", refresh_token: "b", new_password: { length: 8 } }]
        ]) {
            const res = await fetch(`${baseUrl}${route}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
            assert.equal(res.status, 400, `${route} expected 400, got ${res.status}`);
        }
    });
});

test("Auth rate limiter enforces 429 and Retry-After header", async () => {
    const strict = createRateLimiter({ windowMs: 60_000, max: 2, message: "Rate limit hit" });
    const app = createApp({
        rateLimiters: {
            authStrict: strict,
            session: strict,
            general: strict
        }
    });

    await withServer(app, async (baseUrl) => {
        const r1 = await fetch(`${baseUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "bad" })
        });
        const r2 = await fetch(`${baseUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "bad" })
        });
        const r3 = await fetch(`${baseUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "bad" })
        });

        assert.equal(r1.status, 400);
        assert.equal(r2.status, 400);
        assert.equal(r3.status, 429);
        assert.ok(Number(r3.headers.get("retry-after")) >= 1);
    });
});

test("resetUserPassword rejects non-recovery sessions and suspended profiles, and revokes other sessions on recovery", async () => {
    const userId = "11111111-1111-4111-8111-111111111111";
    const normalJwt = makeJwt({ sub: userId, amr: [{ method: "password" }] });
    const recoveryJwt = makeJwt({ sub: userId, amr: [{ method: "recovery" }] });

    assert.deepEqual(extractJwtAmrMethods(normalJwt), ["password"]);
    assert.deepEqual(extractJwtAmrMethods(recoveryJwt), ["recovery"]);

    let profileStatus = "active";
    let revokedScope = null;
    const makeDeps = (jwtToken) => ({
        authClient: {
            auth: {
                setSession: async () => ({
                    data: { user: { id: userId }, session: { access_token: jwtToken } },
                    error: null
                }),
                updateUser: async () => ({ data: { user: { id: userId } }, error: null })
            }
        },
        dbClient: {
            from: () => ({
                select: () => ({
                    eq: () => ({
                        maybeSingle: async () => ({ data: { status: profileStatus }, error: null })
                    })
                })
            }),
            auth: {
                admin: {
                    signOut: async (_t, scope) => {
                        revokedScope = scope;
                        return { error: null };
                    }
                }
            }
        }
    });

    await assert.rejects(
        () => resetUserPassword(normalJwt, "ref", "NewPass123!", makeDeps(normalJwt)),
        (err) => err.statusCode === 403 && err.code === "RECOVERY_SESSION_REQUIRED"
    );

    profileStatus = "suspended";
    await assert.rejects(
        () => resetUserPassword(recoveryJwt, "ref", "NewPass123!", makeDeps(recoveryJwt)),
        (err) => err.statusCode === 403 && err.code === "ACCOUNT_SUSPENDED"
    );

    profileStatus = "active";
    const res = await resetUserPassword(recoveryJwt, "ref", "NewPass123!", makeDeps(recoveryJwt));
    assert.equal(res.user.id, userId);
    assert.equal(revokedScope, "others");
});

test("getPasswordResetRedirectUrl requires HTTPS in production and honors explicit URL", () => {
    assert.throws(
        () => getPasswordResetRedirectUrl({ NODE_ENV: "production" }),
        /not configured/
    );
    assert.throws(
        () => getPasswordResetRedirectUrl({ NODE_ENV: "production", PASSWORD_RESET_REDIRECT_URL: "http://example.com/reset" }),
        /HTTPS/
    );
    assert.equal(
        getPasswordResetRedirectUrl({ NODE_ENV: "production", FRONTEND_ORIGIN: "https://app.circleup.test/" }),
        "https://app.circleup.test/reset-password"
    );
});

test("authorizeAccountAction handles case-insensitive self UUIDs", () => {
    let called = false;
    const req = {
        user: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", role: "user" },
        params: { userId: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA" }
    };
    const res = {
        status() {
            throw new Error("Should not fail");
        }
    };
    authorizeAccountAction(req, res, () => {
        called = true;
    });
    assert.equal(called, true);
    assert.equal(req.targetUserId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
});
