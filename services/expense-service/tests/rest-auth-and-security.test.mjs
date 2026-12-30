import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createRateLimiter } from "../src/middleware/rateLimit.js";
import { AppError } from "../src/utils/errors.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const G1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

async function startServer(app) {
    const srv = app.listen(0, "127.0.0.1");
    await new Promise((r) => srv.once("listening", r));
    return { baseUrl: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}

test("Health, readiness, Helmet headers, fail-closed CORS, malformed JSON, and rate limits", async () => {
    let dbUp = true;
    const app = createApp({
        allowedOrigins: ["http://localhost:5173"],
        checkDbReadiness: async () => ({ ok: dbUp }),
        globalLimit: createRateLimiter({ windowMs: 60_000, max: 4 }),
        supabaseClient: {
            auth: {
                async getUser(tok) {
                    if (tok === "good") return { data: { user: { id: U1, email: "a@example.com" } }, error: null };
                    if (tok === "banned") return { data: { user: null }, error: { code: "user_banned" } };
                    return { data: { user: null }, error: { status: 401 } };
                }
            }
        },
        checkUserStatus: async () => ({ exists: true, active: true }),
        expenseService: {
            async listGroupExpenses() {
                throw new AppError(403, "FORBIDDEN_GROUP_ACCESS", "Not a member");
            }
        }
    });

    const srv = await startServer(app);
    try {
        const h = await fetch(`${srv.baseUrl}/health`);
        assert.equal(h.status, 200);
        assert.ok(h.headers.get("x-content-type-options"));
        assert.ok(h.headers.get("x-request-id"));

        const r1 = await fetch(`${srv.baseUrl}/ready`);
        assert.equal(r1.status, 200);
        dbUp = false;
        const r2 = await fetch(`${srv.baseUrl}/ready`);
        assert.equal(r2.status, 503);

        // Unauthorized & banned & non-member
        assert.equal((await fetch(`${srv.baseUrl}/api/expenses/groups/${G1}`)).status, 401);
        assert.equal((await fetch(`${srv.baseUrl}/api/expenses/groups/${G1}`, { headers: { Authorization: "Bearer bad" } })).status, 401);
        assert.equal((await fetch(`${srv.baseUrl}/api/expenses/groups/${G1}`, { headers: { Authorization: "Bearer banned" } })).status, 403);
        assert.equal((await fetch(`${srv.baseUrl}/api/expenses/groups/${G1}`, { headers: { Authorization: "Bearer good" } })).status, 403);

        // CORS allow vs deny
        const corsBad = await fetch(`${srv.baseUrl}/health`, { headers: { Origin: "https://evil.example" } });
        assert.equal(corsBad.headers.get("access-control-allow-origin"), null);

        // Rate limit hit -> 429 + Retry-After
        const rLim = await fetch(`${srv.baseUrl}/api/expenses/groups/${G1}`, { headers: { Authorization: "Bearer good" } });
        assert.equal(rLim.status, 429);
        assert.ok(rLim.headers.get("retry-after"));
    } finally {
        await srv.close();
    }
});

test("Auth outage returns 503 and malformed JSON returns 400", async () => {
    const app = createApp({
        supabaseClient: {
            auth: {
                async getUser() {
                    return { data: { user: { id: U1 } }, error: null };
                }
            }
        },
        checkUserStatus: async () => {
            throw new AppError(503, "AUTH_UNAVAILABLE", "down");
        }
    });
    const srv = await startServer(app);
    try {
        const res = await fetch(`${srv.baseUrl}/api/expenses/groups/${G1}`, { headers: { Authorization: "Bearer tok" } });
        assert.equal(res.status, 503);

        const badJson = await fetch(`${srv.baseUrl}/api/expenses`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
            body: "{not-json"
        });
        assert.equal(badJson.status, 400);
        const body = await badJson.json();
        assert.equal(body.code, "INVALID_JSON");
        void randomUUID;
    } finally {
        await srv.close();
    }
});
