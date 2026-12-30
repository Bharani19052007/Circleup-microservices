import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { devNull } from "node:os";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.DOTENV_CONFIG_PATH ||= devNull;
process.env.NODE_ENV = "test";
process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SECRET_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_SCHEMA ||= "group_service";
process.env.AUTH_SUPABASE_URL ||= "https://example.supabase.co";
process.env.AUTH_SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";

const toUrl = (p) => pathToFileURL(p).href;
const { createApp } = await import(toUrl(`${SERVICE_DIR}/src/app.js`));
const { createRateLimiter } = await import(toUrl(`${SERVICE_DIR}/src/middleware/rateLimit.js`));
const { createGroup } = await import(toUrl(`${SERVICE_DIR}/src/services/group.service.js`));
const { createInvitation } = await import(toUrl(`${SERVICE_DIR}/src/services/invitation.service.js`));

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

test("Group REST enforces sanitized x-request-id, fail-closed CORS, 400 malformed JSON, and rate limiting", async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, message: "Rate limit hit" });
    const app = createApp({
        allowedOrigins: [],
        rateLimit: limiter
    });

    await withServer(app, async (baseUrl) => {
        const res = await fetch(`${baseUrl}/health`, {
            headers: {
                Origin: "https://evil.example",
                "x-request-id": "invalid id header!@#"
            }
        });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get("access-control-allow-origin"), null);
        assert.match(res.headers.get("x-request-id"), /^[0-9a-f-]{36}$/i);

        const badJson = await fetch(`${baseUrl}/api/groups`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{broken"
        });
        assert.equal(badJson.status, 400);
        const body = await badJson.json();
        assert.equal(body.message, "Invalid JSON payload");

        const r1 = await fetch(`${baseUrl}/api/groups`);
        assert.equal(r1.status, 401);

        const r2 = await fetch(`${baseUrl}/api/groups`);
        assert.equal(r2.status, 401);

        const r3 = await fetch(`${baseUrl}/api/groups`);
        assert.equal(r3.status, 429);
    });
});

test("Group & invitation input validation bounds description length and email length", async () => {
    await assert.rejects(
        () => createGroup("Valid Group", "x".repeat(501), "11111111-1111-4111-8111-111111111111"),
        (err) => err.statusCode === 400 && /500/.test(err.message)
    );

    await assert.rejects(
        () => createInvitation(
            "11111111-1111-4111-8111-111111111111",
            { id: "22222222-2222-4222-8222-222222222222" },
            "EMAIL",
            `${"a".repeat(250)}@b.com`
        ),
        (err) => err.statusCode === 400 && /Invalid email address/.test(err.message)
    );
});
