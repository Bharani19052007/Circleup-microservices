import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
    ENDPOINTS,
    PROBE_UUID,
    isIsolatedIntegrationEnabled,
    isLocationMediaE2eEnabled,
    createExpiredJwt,
    httpRequest,
    assertNoSensitiveLeak,
    runInContainer
} from "./helpers.mjs";

test("REST Health & X-Request-Id correlation across all four running microservices", async () => {
    const targets = [
        { name: "auth-user-service", url: `${ENDPOINTS.auth}/api/auth/test` },
        { name: "group-service", url: `${ENDPOINTS.group}/health` },
        { name: "location-service", url: `${ENDPOINTS.location}/health` },
        { name: "media-service", url: `${ENDPOINTS.media}/health` }
    ];

    for (const target of targets) {
        const reqId = `int-rest-${target.name}-${Date.now()}`;
        const res = await httpRequest(target.url, {
            headers: { "x-request-id": reqId }
        });
        assert.equal(res.status, 200, `${target.name} health expected 200, got ${res.status}`);
        assert.equal(res.headers.get("x-request-id"), reqId);
        assertNoSensitiveLeak(res.text);
    }
});

test("REST Security: missing, malformed, invalid, and expired JWTs are rejected across protected endpoints", async () => {
    const expiredJwt = createExpiredJwt();
    const invalidJwt = "not.a.valid.jwt";

    const protectedEndpoints = [
        { name: "Auth GET /me", method: "GET", url: `${ENDPOINTS.auth}/api/auth/me` },
        { name: "Auth PATCH /me", method: "PATCH", url: `${ENDPOINTS.auth}/api/auth/me`, body: { full_name: "Test" } },
        { name: "Group GET /api/groups", method: "GET", url: `${ENDPOINTS.group}/api/groups` },
        { name: "Group POST /api/groups", method: "POST", url: `${ENDPOINTS.group}/api/groups`, body: { name: "Test" } },
        { name: "Group GET /api/invitations", method: "GET", url: `${ENDPOINTS.group}/api/invitations` },
        { name: "Location GET /live/:groupId", method: "GET", url: `${ENDPOINTS.location}/location/live/${PROBE_UUID}` },
        { name: "Location GET /pins/:groupId", method: "GET", url: `${ENDPOINTS.location}/location/pins/${PROBE_UUID}` },
        { name: "Location POST /start", method: "POST", url: `${ENDPOINTS.location}/location/start`, body: { groupId: PROBE_UUID, latitude: 10, longitude: 10, duration: 5 } },
        { name: "Media POST /upload", method: "POST", url: `${ENDPOINTS.media}/api/media/upload`, body: { groupId: PROBE_UUID } },
        { name: "Media GET /group/:groupId", method: "GET", url: `${ENDPOINTS.media}/api/media/group/${PROBE_UUID}` },
        { name: "Media GET /group/:groupId/storage", method: "GET", url: `${ENDPOINTS.media}/api/media/group/${PROBE_UUID}/storage` },
        { name: "Media GET /download/:mediaId", method: "GET", url: `${ENDPOINTS.media}/api/media/download/${PROBE_UUID}` },
        { name: "Media DELETE /:mediaId", method: "DELETE", url: `${ENDPOINTS.media}/api/media/${PROBE_UUID}` }
    ];

    const badAuthVariants = [
        { label: "missing", headers: {} },
        { label: "malformed", headers: { Authorization: "Basic abc123" } },
        { label: "invalid", headers: { Authorization: `Bearer ${invalidJwt}` } },
        { label: "expired", headers: { Authorization: `Bearer ${expiredJwt}` } }
    ];

    for (const ep of protectedEndpoints) {
        for (const variant of badAuthVariants) {
            const res = await httpRequest(ep.url, {
                method: ep.method,
                headers: {
                    "Content-Type": "application/json",
                    ...variant.headers
                },
                body: ep.body
            });
            assert.equal(
                res.status,
                401,
                `${ep.name} with ${variant.label} auth expected 401, got ${res.status}: ${res.text}`
            );
            assertNoSensitiveLeak(res.text);
        }
    }
});

test(
    "Authenticated E2E lifecycle (isolated test DB only): Auth register/login/me, Group CRUD, Location access & cross-group isolation",
    {
        skip: isIsolatedIntegrationEnabled() && isLocationMediaE2eEnabled()
            ? false
            : "BLOCKED: Location/Media E2E requires CIRCLEUP_LOCATION_MEDIA_ISOLATED=true"
    },
    async () => {
        const [authEnv, groupEnv, locEnv, mediaEnv] = await Promise.all([
            runInContainer("auth-user-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL }));`),
            runInContainer("group-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL, authUrl: process.env.AUTH_SUPABASE_URL }));`),
            runInContainer("location-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL }));`),
            runInContainer("media-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL, authUrl: process.env.AUTH_SUPABASE_URL }));`)
        ]);
        assert.equal(authEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(groupEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(groupEnv.authUrl, "http://supabase_kong_circleup:8000");
        assert.equal(locEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(mediaEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(mediaEnv.authUrl, "http://supabase_kong_circleup:8000");

        const suffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
        const password = `Tst!${crypto.randomBytes(12).toString("hex")}9a`;
        const emailA = `circleup-int-a-${suffix}@example.com`;
        const emailB = `circleup-int-b-${suffix}@example.com`;

        let tokenA = null;
        let tokenB = null;
        let groupId = null;
        let pinId = null;

        try {
            // 1. Register & login disposable User A and User B
            const regA = await httpRequest(`${ENDPOINTS.auth}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailA, password }
            });
            assert.equal(regA.status, 201, `User A registration failed: ${regA.text}`);

            const loginA = await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailA, password }
            });
            assert.equal(loginA.status, 200, "User A login failed");
            tokenA = loginA.json?.data?.session?.access_token;
            assert.ok(tokenA, "User A access token missing");

            const regB = await httpRequest(`${ENDPOINTS.auth}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailB, password }
            });
            assert.equal(regB.status, 201, "User B registration failed");

            const loginB = await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailB, password }
            });
            assert.equal(loginB.status, 200, "User B login failed");
            tokenB = loginB.json?.data?.session?.access_token;
            assert.ok(tokenB, "User B access token missing");

            // 2. Auth GET /me with valid JWT
            const meA = await httpRequest(`${ENDPOINTS.auth}/api/auth/me`, {
                headers: { Authorization: `Bearer ${tokenA}` }
            });
            assert.equal(meA.status, 200);
            assert.ok(meA.json?.data?.id);

            // 3. Create disposable group as User A
            const createGrp = await httpRequest(`${ENDPOINTS.group}/api/groups`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenA}`
                },
                body: { name: `IntTest-${suffix}`, description: "Disposable integration group" }
            });
            assert.equal(createGrp.status, 201);
            groupId = createGrp.json?.data?.id;
            assert.ok(groupId);

            // 4. Non-member User B denied on Group & Location
            const grpB = await httpRequest(`${ENDPOINTS.group}/api/groups/${groupId}`, {
                headers: { Authorization: `Bearer ${tokenB}` }
            });
            assert.ok([403, 404].includes(grpB.status));

            const locLiveB = await httpRequest(`${ENDPOINTS.location}/location/live/${groupId}`, {
                headers: { Authorization: `Bearer ${tokenB}` }
            });
            assert.equal(locLiveB.status, 403);

            // 5. Member User A Location pin & live sharing read/write
            const startLoc = await httpRequest(`${ENDPOINTS.location}/location/start`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenA}`
                },
                body: { groupId, latitude: 12.9716, longitude: 77.5946, duration: 5 }
            });
            assert.equal(startLoc.status, 200);

            const liveA = await httpRequest(`${ENDPOINTS.location}/location/live/${groupId}`, {
                headers: { Authorization: `Bearer ${tokenA}` }
            });
            assert.equal(liveA.status, 200);

            const createPin = await httpRequest(`${ENDPOINTS.location}/location/pin`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${tokenA}`
                },
                body: { groupId, latitude: 12.9716, longitude: 77.5946, label: "Integration Pin" }
            });
            assert.equal(createPin.status, 201);
            pinId = createPin.json?.data?.id;
        } finally {
            if (tokenA && pinId) {
                await httpRequest(`${ENDPOINTS.location}/location/pin/${pinId}`, {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${tokenA}` }
                }).catch(() => {});
            }
            if (tokenA && groupId) {
                await httpRequest(`${ENDPOINTS.location}/location/stop`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${tokenA}`
                    },
                    body: { groupId }
                }).catch(() => {});
                await httpRequest(`${ENDPOINTS.group}/api/groups/${groupId}`, {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${tokenA}` }
                }).catch(() => {});
            }
            if (tokenA) {
                await httpRequest(`${ENDPOINTS.auth}/api/auth/account`, {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${tokenA}` }
                }).catch(() => {});
            }
            if (tokenB) {
                await httpRequest(`${ENDPOINTS.auth}/api/auth/account`, {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${tokenB}` }
                }).catch(() => {});
            }
        }
    }
);
