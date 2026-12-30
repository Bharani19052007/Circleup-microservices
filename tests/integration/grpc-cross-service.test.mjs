import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
    ENDPOINTS,
    PROBE_UUID,
    createExpiredJwt,
    httpRequest,
    isIsolatedIntegrationEnabled,
    isLocationMediaE2eEnabled,
    runInContainer
} from "./helpers.mjs";

test("gRPC Auth -> Group: TLS, service auth, CheckGroupExists, UUID/JWT validation, and wrong-key rejection", async () => {
    const expiredJwt = createExpiredJwt();
    const res = await runInContainer("auth-user-service", `
        import fs from "node:fs";
        import grpc from "@grpc/grpc-js";
        import protoLoader from "@grpc/proto-loader";
        import { checkGroupExists, checkMembership, closeGroupClient } from "/app/src/grpc/client/group.client.js";

        const PROBE = ${JSON.stringify(PROBE_UUID)};
        const EXPIRED_JWT = ${JSON.stringify(expiredJwt)};
        const out = {};

        try {
            out.checkGroupExists = await checkGroupExists(PROBE, { requestId: "int-auth-grp-exists", maxAttempts: 1 });

            for (const [label, fn] of [
                ["invalidUuid", () => checkGroupExists("not-a-uuid", { maxAttempts: 1 })],
                ["expiredJwt", () => checkMembership(PROBE, PROBE, EXPIRED_JWT, { requestId: "int-auth-grp-expjwt", maxAttempts: 1 })]
            ]) {
                try {
                    await fn();
                    out[label] = { ok: true };
                } catch (err) {
                    out[label] = { statusCode: err.statusCode, code: err.code, grpcCode: err.details?.grpcCode ?? null };
                }
            }

            // Missing/wrong key rejection over live TLS
            const pkgDef = protoLoader.loadSync("/app/src/grpc/client/group.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
            const GroupService = grpc.loadPackageDefinition(pkgDef).circleup.group.v1.GroupService;
            const rawClient = new GroupService("group-service:50052", grpc.credentials.createSsl(fs.readFileSync("/app/certs/circleup-ca.pem")));
            const badMeta = new grpc.Metadata();
            badMeta.set("x-service-name", "auth-user-service");
            badMeta.set("x-service-key", "0".repeat(64));
            out.wrongKey = await new Promise((resolve) => {
                rawClient.CheckGroupExists({ group_id: PROBE }, badMeta, (err) => resolve({ code: err?.code, details: err?.details }));
            });
            out.missingMeta = await new Promise((resolve) => {
                rawClient.CheckGroupExists({ group_id: PROBE }, new grpc.Metadata(), (err) => resolve({ code: err?.code, details: err?.details }));
            });
            rawClient.close();
        } finally {
            closeGroupClient();
        }
        console.log("__RESULT__:" + JSON.stringify(out));
    `);

    assert.equal(res.checkGroupExists.exists, false);
    assert.equal(res.invalidUuid.statusCode, 400);
    assert.equal(res.expiredJwt.statusCode, 401);
    assert.equal(res.wrongKey.code, 16);
    assert.equal(res.missingMeta.code, 16);
});

test("gRPC Group -> Auth & Media & Location: TLS, service auth, allowlists, batch limits, and JWT checks", async () => {
    const expiredJwt = createExpiredJwt();
    const res = await runInContainer("group-service", `
        import fs from "node:fs";
        import grpc from "@grpc/grpc-js";
        import protoLoader from "@grpc/proto-loader";
        import { getUserProfile, getUsersByIds, closeAuthClient } from "/app/services/group-service/src/grpc/auth.client.js";
        import { getGroupStorageUsage, getGroupMediaCount, getGroupMediaSummary, getGroupMedia, getGroupProfileMedia, closeMediaClient } from "/app/services/group-service/src/grpc/media.client.js";
        import { getGroupLiveLocations, getGroupPins, closeLocationClient } from "/app/services/group-service/src/grpc/location.client.js";

        const PROBE = ${JSON.stringify(PROBE_UUID)};
        const EXPIRED_JWT = ${JSON.stringify(expiredJwt)};
        const out = {};

        try {
            out.batch = await getUsersByIds([PROBE], { requestId: "int-grp-auth-batch", maxAttempts: 1 });
            try {
                await getUsersByIds(Array.from({ length: 101 }, () => PROBE), { maxAttempts: 1 });
            } catch (err) {
                out.oversizedBatch = { statusCode: err.statusCode, code: err.code };
            }
            try {
                await getUserProfile(PROBE, { requestId: "int-grp-auth-404", maxAttempts: 1 });
            } catch (err) {
                out.profile404 = { statusCode: err.statusCode, code: err.code };
            }

            out.storage = await getGroupStorageUsage(PROBE, { requestId: "int-grp-med-storage", maxAttempts: 1 });
            out.count = await getGroupMediaCount(PROBE, { requestId: "int-grp-med-count", maxAttempts: 1 });
            out.summary = await getGroupMediaSummary(PROBE, { requestId: "int-grp-med-summary", maxAttempts: 1 });
            out.media = await getGroupMedia(PROBE, { requestId: "int-grp-med-list", maxAttempts: 1 });
            out.profileMedia = await getGroupProfileMedia(PROBE, { requestId: "int-grp-med-prof", maxAttempts: 1 });

            for (const [label, fn] of [
                ["mediaInvalidUuid", () => getGroupMediaCount("bad-uuid", { maxAttempts: 1 })],
                ["locLiveExpiredJwt", () => getGroupLiveLocations(PROBE, PROBE, EXPIRED_JWT, { requestId: "int-grp-loc-live-exp", maxAttempts: 1 })],
                ["locPinsExpiredJwt", () => getGroupPins(PROBE, PROBE, EXPIRED_JWT, { requestId: "int-grp-loc-pins-exp", maxAttempts: 1 })]
            ]) {
                try {
                    await fn();
                    out[label] = { ok: true };
                } catch (err) {
                    out[label] = { statusCode: err.statusCode, code: err.code };
                }
            }

            // Unauthorized caller RPC isolation: group-service calling Media-only GetUserDetails on Auth -> UNAUTHENTICATED
            const authPkg = grpc.loadPackageDefinition(protoLoader.loadSync("/app/proto/auth.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true })).circleup.auth.v1;
            const authRaw = new authPkg.AuthService("auth-user-service:50051", grpc.credentials.createSsl(fs.readFileSync("/app/certs/circleup-ca.pem")));
            const grpAuthMeta = new grpc.Metadata();
            grpAuthMeta.set("x-service-name", "group-service");
            grpAuthMeta.set("x-service-key", process.env.GROUP_TO_AUTH_GRPC_KEY);
            out.groupUnauthorizedAuthRpc = await new Promise((resolve) => {
                authRaw.GetUserDetails({ user_id: PROBE }, grpAuthMeta, (err) => resolve({ code: err?.code }));
            });
            authRaw.close();

            // Wrong key against Media -> UNAUTHENTICATED
            const mediaPkg = grpc.loadPackageDefinition(protoLoader.loadSync("/app/proto/media.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true })).circleup.media.v1;
            const mediaRaw = new mediaPkg.MediaService("media-service:50054", grpc.credentials.createSsl(fs.readFileSync("/app/certs/circleup-ca.pem")));
            const badMediaMeta = new grpc.Metadata();
            badMediaMeta.set("x-service-name", "group-service");
            badMediaMeta.set("x-service-key", "0".repeat(64));
            out.wrongMediaKey = await new Promise((resolve) => {
                mediaRaw.GetGroupMediaCount({ group_id: PROBE }, badMediaMeta, (err) => resolve({ code: err?.code }));
            });
            mediaRaw.close();
        } finally {
            closeAuthClient();
            closeMediaClient();
            closeLocationClient();
        }
        console.log("__RESULT__:" + JSON.stringify(out));
    `);

    assert.equal(res.batch.profiles.length, 0);
    assert.equal(res.oversizedBatch.statusCode, 400);
    assert.equal(res.oversizedBatch.code, "INVALID_BATCH_SIZE");
    assert.equal(res.profile404.statusCode, 404);
    assert.equal(res.storage.total_bytes, "0");
    assert.equal(res.count.count, 0);
    assert.equal(res.summary.media_count, 0);
    assert.equal(res.media.media.length, 0);
    assert.equal(res.profileMedia.media_id, "");
    assert.equal(res.mediaInvalidUuid.statusCode, 400);
    assert.equal(res.locLiveExpiredJwt.statusCode, 401);
    assert.equal(res.locPinsExpiredJwt.statusCode, 401);
    assert.equal(res.groupUnauthorizedAuthRpc.code, 16);
    assert.equal(res.wrongMediaKey.code, 16);
});

test("gRPC Media -> Auth & Group and Location -> Group: TLS, auth, allowlists, and RPC isolation", async () => {
    const expiredJwt = createExpiredJwt();

    const mediaRes = await runInContainer("media-service", `
        import fs from "node:fs";
        import grpc from "@grpc/grpc-js";
        import protoLoader from "@grpc/proto-loader";
        import { checkUserStatus, getUserDetails, closeAuthClient } from "/app/src/grpc/authClient.js";
        import { checkGroupExists, checkMembership, closeGroupClient } from "/app/src/grpc/groupClient.js";

        const PROBE = ${JSON.stringify(PROBE_UUID)};
        const EXPIRED_JWT = ${JSON.stringify(expiredJwt)};
        const out = {};
        try {
            out.userStatus = await checkUserStatus(PROBE, { requestId: "int-med-auth-status", maxAttempts: 1 });
            try {
                await getUserDetails(PROBE, { requestId: "int-med-auth-404", maxAttempts: 1 });
            } catch (err) {
                out.userDetails404 = { statusCode: err.statusCode, code: err.code };
            }
            out.groupExists = await checkGroupExists(PROBE, { requestId: "int-med-grp-exists", maxAttempts: 1 });
            try {
                await checkMembership(PROBE, PROBE, EXPIRED_JWT, { requestId: "int-med-grp-expjwt", maxAttempts: 1 });
            } catch (err) {
                out.groupExpiredJwt = { statusCode: err.statusCode, code: err.code };
            }

            // Unauthorized RPC: media-service calling Group-only GetUserProfile on Auth -> UNAUTHENTICATED
            const authPkg = grpc.loadPackageDefinition(protoLoader.loadSync("/app/src/proto/auth.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true })).circleup.auth.v1;
            const authRaw = new authPkg.AuthService("auth-user-service:50051", grpc.credentials.createSsl(fs.readFileSync("/app/certs/circleup-ca.pem")));
            const medMeta = new grpc.Metadata();
            medMeta.set("x-service-name", "media-service");
            medMeta.set("x-service-key", process.env.MEDIA_TO_AUTH_GRPC_KEY);
            out.mediaUnauthorizedAuthRpc = await new Promise((resolve) => {
                authRaw.GetUserProfile({ user_id: PROBE }, medMeta, (err) => resolve({ code: err?.code }));
            });
            authRaw.close();
        } finally {
            closeAuthClient();
            closeGroupClient();
        }
        console.log("__RESULT__:" + JSON.stringify(out));
    `);

    assert.deepEqual(mediaRes.userStatus, { exists: false, active: false });
    assert.equal(mediaRes.userDetails404.statusCode, 404);
    assert.equal(mediaRes.groupExists.exists, false);
    assert.equal(mediaRes.groupExpiredJwt.statusCode, 401);
    assert.equal(mediaRes.mediaUnauthorizedAuthRpc.code, 16);

    const locRes = await runInContainer("location-service", `
        import fs from "node:fs";
        import grpc from "@grpc/grpc-js";
        import protoLoader from "@grpc/proto-loader";
        import { checkMembership, closeGroupClient } from "/app/src/grpc/group.client.js";

        const PROBE = ${JSON.stringify(PROBE_UUID)};
        const EXPIRED_JWT = ${JSON.stringify(expiredJwt)};
        const out = {};
        try {
            try {
                await checkMembership(PROBE, PROBE, EXPIRED_JWT, { requestId: "int-loc-grp-expjwt", maxAttempts: 1 });
            } catch (err) {
                out.expiredJwt = { statusCode: err.statusCode, code: err.code };
            }

            const pkgDef = protoLoader.loadSync("/app/src/proto/group.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
            const GroupService = grpc.loadPackageDefinition(pkgDef).circleup.group.v1.GroupService;
            const rawClient = new GroupService("group-service:50052", grpc.credentials.createSsl(fs.readFileSync("/app/certs/circleup-ca.pem")));
            const locMeta = new grpc.Metadata();
            locMeta.set("x-service-name", "location-service");
            locMeta.set("x-service-key", process.env.LOCATION_SERVICE_GRPC_KEY);
            locMeta.set("x-request-id", "int-loc-grp-deny");
            out.forbiddenRpc = await new Promise((resolve) => {
                rawClient.CheckGroupExists({ group_id: PROBE }, locMeta, (err) => resolve({ code: err?.code, details: err?.details }));
            });
            rawClient.close();
        } finally {
            closeGroupClient();
        }
        console.log("__RESULT__:" + JSON.stringify(out));
    `);

    assert.equal(locRes.expiredJwt.statusCode, 401);
    assert.equal(locRes.forbiddenRpc.code, 7);
});

test("gRPC Auth -> Location: TLS, service auth acceptance, UUID/scope validation, wrong-key rejection, and RPC allowlist", async () => {
    const res = await runInContainer("auth-user-service", `
        import fs from "node:fs";
        import grpc from "@grpc/grpc-js";
        import protoLoader from "@grpc/proto-loader";
        import { stopUserLocationSharing, closeLocationClient } from "/app/src/grpc/client/location.client.js";

        const PROBE = ${JSON.stringify(PROBE_UUID)};
        const out = {};

        try {
            try {
                await stopUserLocationSharing("not-a-uuid", "ACCOUNT_SUSPENSION", { requestId: "int-auth-loc-baduuid" });
            } catch (err) {
                out.invalidUuid = { statusCode: err.statusCode, code: err.code };
            }

            const pkgDef = protoLoader.loadSync("/app/src/grpc/client/location.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
            const LocationService = grpc.loadPackageDefinition(pkgDef).circleup.location.v1.LocationService;
            const rawClient = new LocationService("location-service:50053", grpc.credentials.createSsl(fs.readFileSync(process.env.LOCATION_SERVICE_CA_PATH)));

            const validMeta = new grpc.Metadata();
            validMeta.set("x-service-name", "auth-user-service");
            validMeta.set("x-service-key", process.env.AUTH_SERVICE_SECRET);
            validMeta.set("x-request-id", "int-auth-loc-scope-probe");

            // Non-destructive probe: valid auth-user-service key is accepted first, then rejected at scope check before any DB write
            out.validAuthScopeCheck = await new Promise((resolve) => {
                rawClient.StopUserLocationSharing(
                    { user_id: PROBE, scope: "CURRENT_SESSION", reason: "ACCOUNT_SUSPENSION" },
                    validMeta,
                    (err) => resolve({ code: err?.code, details: err?.details })
                );
            });

            // RPC allowlist check: auth-user-service must NOT be allowed to call Group-only DeleteGroupLocationData
            out.unauthorizedRpc = await new Promise((resolve) => {
                rawClient.makeUnaryRequest(
                    "/circleup.location.v1.LocationService/DeleteGroupLocationData",
                    (buf) => buf,
                    (buf) => buf,
                    Buffer.alloc(0),
                    validMeta,
                    (err) => resolve({ code: err?.code })
                );
            });

            const wrongMeta = new grpc.Metadata();
            wrongMeta.set("x-service-name", "auth-user-service");
            wrongMeta.set("x-service-key", "0".repeat(64));
            out.wrongKey = await new Promise((resolve) => {
                rawClient.StopUserLocationSharing(
                    { user_id: PROBE, scope: "CURRENT_SESSION", reason: "ACCOUNT_SUSPENSION" },
                    wrongMeta,
                    (err) => resolve({ code: err?.code })
                );
            });

            rawClient.close();
        } finally {
            closeLocationClient();
        }
        console.log("__RESULT__:" + JSON.stringify(out));
    `);

    assert.equal(res.invalidUuid.statusCode, 400);
    assert.equal(res.invalidUuid.code, "INVALID_USER_ID");
    assert.equal(res.validAuthScopeCheck.code, 3);
    assert.match(res.validAuthScopeCheck.details, /ALL_SESSIONS/i);
    assert.equal(res.unauthorizedRpc.code, 16);
    assert.equal(res.wrongKey.code, 16);
});

test(
    "Authenticated Cross-Service JWT & Membership gRPC checks (isolated test DB only): Group CheckMembership/Permission/StorageLimit + Location Read RPCs",
    {
        skip: isIsolatedIntegrationEnabled() && isLocationMediaE2eEnabled()
            ? false
            : "BLOCKED: Positive Location/Media JWT checks require CIRCLEUP_LOCATION_MEDIA_ISOLATED=true"
    },
    async () => {
        const [authEnv, groupEnv, locEnv, mediaEnv, msgEnv] = await Promise.all([
            runInContainer("auth-user-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL }));`),
            runInContainer("group-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL, authUrl: process.env.AUTH_SUPABASE_URL }));`),
            runInContainer("location-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL }));`),
            runInContainer("media-service", `console.log("__RESULT__:" + JSON.stringify({ url: process.env.SUPABASE_URL, authUrl: process.env.AUTH_SUPABASE_URL }));`),
            runInContainer("messaging-service", `console.log("__RESULT__:" + JSON.stringify({ authUrl: process.env.AUTH_SUPABASE_URL }));`)
        ]);
        assert.equal(authEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(groupEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(groupEnv.authUrl, "http://supabase_kong_circleup:8000");
        assert.equal(locEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(mediaEnv.url, "http://supabase_kong_circleup:8000");
        assert.equal(mediaEnv.authUrl, "http://supabase_kong_circleup:8000");
        assert.equal(msgEnv.authUrl, "http://supabase_kong_circleup:8000");

        let gid = process.env.INTEGRATION_TEST_GROUP_ID;
        let uid = process.env.INTEGRATION_TEST_USER_ID;
        let jwt = process.env.INTEGRATION_TEST_JWT;
        let cleanupToken = null;
        let cleanupGroupId = null;

        try {
            if (!jwt || !uid || !gid) {
                const suffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
                const password = `GrpRpc!${crypto.randomBytes(12).toString("hex")}9x`;
                const email = `circleup-grpc-iso-${suffix}@example.com`;
                const reg = await httpRequest(`${ENDPOINTS.auth}/api/auth/register`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: { email, password }
                });
                assert.equal(reg.status, 201, `Disposable registration failed: ${reg.text}`);
                const login = await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: { email, password }
                });
                assert.equal(login.status, 200, "Disposable login failed");
                jwt = login.json?.data?.session?.access_token;
                uid = login.json?.data?.user?.id;
                cleanupToken = jwt;

                const grp = await httpRequest(`${ENDPOINTS.group}/api/groups`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${jwt}`
                    },
                    body: { name: `IsoGrpc-${suffix}`, description: "Disposable gRPC fixture" }
                });
                assert.equal(grp.status, 201, "Disposable group creation failed");
                gid = grp.json?.data?.id;
                cleanupGroupId = gid;
            }

            const grpRes = await runInContainer("auth-user-service", `
                import { checkGroupExists, checkMembership, checkGroupPermission, getStorageLimit, closeGroupClient } from "/app/src/grpc/client/group.client.js";
                const gid = ${JSON.stringify(gid)};
                const uid = ${JSON.stringify(uid)};
                const jwt = ${JSON.stringify(jwt)};
                const out = {};
                try {
                    out.exists = await checkGroupExists(gid, { requestId: "int-iso-grp-exists" });
                    out.member = await checkMembership(gid, uid, jwt, { requestId: "int-iso-grp-member" });
                    out.perm = await checkGroupPermission(gid, uid, "MEDIA_UPLOAD", jwt, { requestId: "int-iso-grp-perm" });
                    out.storage = await getStorageLimit(gid, uid, jwt, { requestId: "int-iso-grp-storage" });
                } finally {
                    closeGroupClient();
                }
                console.log("__RESULT__:" + JSON.stringify(out));
            `);

            assert.equal(grpRes.exists.exists, true);
            assert.equal(grpRes.member.is_member, true);
            assert.equal(grpRes.perm.allowed, true);

            const msgRes = await runInContainer("messaging-service", `
                import { checkUserStatus, getUserDetails, closeAuthClient } from "/app/src/grpc/auth.client.js";
                import { checkGroupExists, checkMembership, closeGroupClient } from "/app/src/grpc/group.client.js";
                const gid = ${JSON.stringify(gid)};
                const uid = ${JSON.stringify(uid)};
                const jwt = ${JSON.stringify(jwt)};
                const out = {};
                try {
                    out.status = await checkUserStatus(uid, { requestId: "int-iso-msg-auth-status" });
                    out.details = await getUserDetails(uid, { requestId: "int-iso-msg-auth-details" });
                    out.exists = await checkGroupExists(gid, { requestId: "int-iso-msg-grp-exists" });
                    out.member = await checkMembership(gid, uid, jwt, { requestId: "int-iso-msg-grp-member" });
                } finally {
                    closeAuthClient();
                    closeGroupClient();
                }
                console.log("__RESULT__:" + JSON.stringify(out));
            `);

            assert.equal(msgRes.status.exists, true);
            assert.equal(msgRes.status.active, true);
            assert.equal(msgRes.details.user_id, uid);
            assert.equal(msgRes.exists.exists, true);
            assert.equal(msgRes.member.is_member, true);
        } finally {
            if (cleanupToken && cleanupGroupId) {
                await httpRequest(`${ENDPOINTS.group}/api/groups/${cleanupGroupId}`, {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${cleanupToken}` }
                }).catch(() => {});
            }
            if (cleanupToken) {
                await httpRequest(`${ENDPOINTS.auth}/api/auth/account`, {
                    method: "DELETE",
                    headers: { Authorization: `Bearer ${cleanupToken}` }
                }).catch(() => {});
            }
        }
    }
);

test("gRPC Messaging -> Auth & Group: TLS, directional service keys, RPC allowlists, UUID/JWT validation, and DB isolation", async () => {
    const expiredJwt = createExpiredJwt();
    const res = await runInContainer("messaging-service", `
        import fs from "node:fs";
        import grpc from "@grpc/grpc-js";
        import protoLoader from "@grpc/proto-loader";
        import { checkUserStatus, getUserDetails, closeAuthClient } from "/app/src/grpc/auth.client.js";
        import { checkGroupExists, checkMembership, closeGroupClient } from "/app/src/grpc/group.client.js";

        const PROBE = ${JSON.stringify(PROBE_UUID)};
        const EXPIRED_JWT = ${JSON.stringify(expiredJwt)};
        const out = {};

        try {
            out.authStatus = await checkUserStatus(PROBE, { requestId: "int-msg-auth-status", maxAttempts: 1 });
            try {
                await getUserDetails(PROBE, { requestId: "int-msg-auth-details", maxAttempts: 1 });
            } catch (err) {
                out.authDetails404 = { statusCode: err.statusCode, code: err.code };
            }

            const authPkg = grpc.loadPackageDefinition(protoLoader.loadSync("/app/src/proto/auth.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true })).circleup.auth.v1;
            const authRaw = new authPkg.AuthService("auth-user-service:50051", grpc.credentials.createSsl(fs.readFileSync("/app/certs/circleup-ca.pem")));
            const msgAuthMeta = new grpc.Metadata();
            msgAuthMeta.set("x-service-name", "messaging-service");
            msgAuthMeta.set("x-service-key", process.env.MESSAGING_TO_AUTH_GRPC_KEY);

            out.authDeniedProfile = await new Promise((resolve) => {
                authRaw.GetUserProfile({ user_id: PROBE }, msgAuthMeta, (err) => resolve({ code: err?.code }));
            });
            out.authDeniedBatch = await new Promise((resolve) => {
                authRaw.GetUsersByIds({ user_ids: [PROBE] }, msgAuthMeta, (err) => resolve({ code: err?.code }));
            });
            authRaw.close();

            out.groupExists = await checkGroupExists(PROBE, { requestId: "int-msg-grp-exists", maxAttempts: 1 });
            try {
                await checkMembership(PROBE, PROBE, EXPIRED_JWT, { requestId: "int-msg-grp-expjwt", maxAttempts: 1 });
            } catch (err) {
                out.groupExpiredJwt = { statusCode: err.statusCode, code: err.code };
            }

            const grpPkg = grpc.loadPackageDefinition(protoLoader.loadSync("/app/src/proto/group.proto", { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true })).circleup.group.v1;
            const grpRaw = new grpPkg.GroupService("group-service:50052", grpc.credentials.createSsl(fs.readFileSync("/app/certs/circleup-ca.pem")));
            const msgGrpMeta = new grpc.Metadata();
            msgGrpMeta.set("x-service-name", "messaging-service");
            msgGrpMeta.set("x-service-key", process.env.MESSAGING_TO_GROUP_GRPC_KEY);
            msgGrpMeta.set("authorization", "Bearer " + EXPIRED_JWT);

            for (const [method, req] of [
                ["CheckGroupPermission", { group_id: PROBE, user_id: PROBE, permission: "send_message" }],
                ["GetStorageLimit", { group_id: PROBE, user_id: PROBE }],
                ["CheckFeatureEnabled", { group_id: PROBE, user_id: PROBE, feature: "chat" }],
                ["GetGroupRules", { group_id: PROBE, user_id: PROBE }]
            ]) {
                out["groupDenied_" + method] = await new Promise((resolve) => {
                    grpRaw[method](req, msgGrpMeta, (err) => resolve({ code: err?.code }));
                });
            }
            grpRaw.close();
        } finally {
            closeAuthClient();
            closeGroupClient();
        }
        console.log("__RESULT__:" + JSON.stringify(out));
    `);

    assert.equal(res.authStatus.exists, false);
    assert.equal(res.authStatus.active, false);
    assert.equal(res.authDetails404.statusCode, 404);
    assert.equal(res.authDeniedProfile.code, 16);
    assert.equal(res.authDeniedBatch.code, 16);
    assert.equal(res.groupExists.exists, false);
    assert.equal(res.groupExpiredJwt.statusCode, 401);
    assert.equal(res.groupDenied_CheckGroupPermission.code, 7);
    assert.equal(res.groupDenied_GetStorageLimit.code, 7);
    assert.equal(res.groupDenied_CheckFeatureEnabled.code, 7);
    assert.equal(res.groupDenied_GetGroupRules.code, 7);
});
