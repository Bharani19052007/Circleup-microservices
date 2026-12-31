import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { createRequire } from "node:module";

import {
    ENDPOINTS,
    assertNoSensitiveLeak,
    httpRequest,
    isIsolatedIntegrationEnabled,
    isLocationMediaE2eEnabled,
    runInContainer
} from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("../../services/messaging-service/node_modules/@supabase/supabase-js");
const pg = require("../../services/messaging-service/node_modules/pg");
const { io: createSocketClient } = require("../../services/messaging-service/node_modules/socket.io-client");

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        c ^= buf[i];
        for (let k = 0; k < 8; k += 1) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
}

function createSyntheticPng(width = 4, height = 4) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const raw = Buffer.alloc((1 + width * 4) * height, 0xff);
    for (let y = 0; y < height; y += 1) {
        raw[y * (1 + width * 4)] = 0;
    }
    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        pngChunk("IHDR", ihdr),
        pngChunk("IDAT", idat),
        pngChunk("IEND", Buffer.alloc(0))
    ]);
}

async function uploadMultipartImage(groupId, token, pngBuffer, fileName = "e2e-test.png") {
    const form = new FormData();
    form.append("groupId", groupId);
    form.append("image", new Blob([pngBuffer], { type: "image/png" }), fileName);

    const res = await fetch(`${ENDPOINTS.media}/api/media/upload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form
    });
    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        json = null;
    }
    return { status: res.status, text, json };
}

function connectSocket(token, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
        const socket = createSocketClient(ENDPOINTS.messaging, {
            transports: ["websocket"],
            reconnection: false,
            forceNew: true,
            timeout: timeoutMs,
            auth: { token }
        });

        let settled = false;
        const timer = setTimeout(() => {
            if (!settled) {
                settled = true;
                cleanup();
                socket.close();
                reject(new Error(`Socket connect timeout after ${timeoutMs}ms`));
            }
        }, timeoutMs);

        const cleanup = () => {
            clearTimeout(timer);
            socket.off("connect", onConnect);
            socket.off("connect_error", onError);
        };

        const onConnect = () => {
            if (!settled) {
                settled = true;
                cleanup();
                resolve(socket);
            }
        };

        const onError = (err) => {
            if (!settled) {
                settled = true;
                cleanup();
                socket.close();
                reject(err);
            }
        };

        socket.once("connect", onConnect);
        socket.once("connect_error", onError);
    });
}

async function fetchStorageSignedUrlStatus(rawSignedUrl, localBaseUrl) {
    const url = new URL(rawSignedUrl);
    const localBase = new URL(localBaseUrl);
    url.protocol = localBase.protocol;
    url.host = localBase.host;
    const res = await fetch(url.toString(), { method: "GET" });
    return res.status;
}

async function snapshotCounts(dbPool) {
    const res = await dbPool.query(`
        SELECT
            (SELECT count(*)::int FROM auth.users) AS auth_users,
            (SELECT count(*)::int FROM public.profiles) AS profiles,
            (SELECT count(*)::int FROM public.groups) AS pub_groups,
            (SELECT count(*)::int FROM group_service.groups) AS grp_svc_groups,
            (SELECT count(*)::int FROM group_service.location_cleanup_outbox) AS outbox_rows,
            (SELECT count(*)::int FROM location_service.live_locations) AS live_locations,
            (SELECT count(*)::int FROM location_service.location_pins) AS location_pins,
            (SELECT count(*)::int FROM public.media) AS media_rows,
            (SELECT count(*)::int FROM public.group_profile_media) AS profile_media_rows,
            (SELECT count(*)::int FROM storage.objects WHERE bucket_id = 'circle-up') AS storage_objects
    `);
    return res.rows[0];
}

test(
    "Isolated E2E: Location sharing, Group Media permissions, Profile Media gRPC, Suspension/Reactivation, and Deletion cleanup",
    {
        skip: isIsolatedIntegrationEnabled() && isLocationMediaE2eEnabled()
            ? false
            : "BLOCKED: Location/Media E2E requires CIRCLEUP_LOCATION_MEDIA_ISOLATED=true"
    },
    async () => {
        const localSupaUrl = process.env.LOCAL_SUPABASE_URL;
        const localSupaServiceKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;
        const localDbUrl = process.env.LOCAL_MESSAGING_DATABASE_URL;

        assert.ok(
            localSupaUrl && (localSupaUrl.startsWith("http://127.0.0.1:") || localSupaUrl.startsWith("http://localhost:")),
            "LOCAL_SUPABASE_URL must point to local isolated Supabase"
        );
        assert.ok(localSupaServiceKey, "LOCAL_SUPABASE_SERVICE_ROLE_KEY is required");
        assert.ok(localDbUrl, "LOCAL_MESSAGING_DATABASE_URL is required");

        // Verify ALL FIVE containers are bound strictly to local Supabase before creating any fixtures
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

        const adminSupabase = createClient(localSupaUrl, localSupaServiceKey, {
            auth: { persistSession: false, autoRefreshToken: false }
        });
        const dbPool = new pg.Pool({ connectionString: localDbUrl, connectionTimeoutMillis: 5000 });
        const baseline = await snapshotCounts(dbPool);

        const suffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
        const password = `LmlE2e!${crypto.randomBytes(12).toString("hex")}9x`;
        const emailA = `circleup-lml-owner-${suffix}@example.com`;
        const emailB = `circleup-lml-member-${suffix}@example.com`;
        const emailC = `circleup-lml-outsider-${suffix}@example.com`;
        const emailAdmin = `circleup-lml-admin-${suffix}@example.com`;

        const createdUserIds = [];
        const createdAdminUserIds = [];
        const createdGroupIds = [];
        const createdMediaIds = [];
        const createdStoragePaths = [];

        const registerAndLogin = async (email) => {
            const reg = await httpRequest(`${ENDPOINTS.auth}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email, password }
            });
            assert.equal(reg.status, 201, `Register failed for ${email}: ${reg.text}`);
            if (reg.json?.data?.user?.id) {
                createdUserIds.push(reg.json.data.user.id);
            }

            const login = await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email, password }
            });
            assert.equal(login.status, 200, `Login failed for ${email}: ${login.text}`);
            const token = login.json?.data?.session?.access_token;
            const userId = login.json?.data?.user?.id;
            assert.ok(token && userId);
            if (!createdUserIds.includes(userId)) {
                createdUserIds.push(userId);
            }
            return { token, userId };
        };

        try {
            // Setup disposable accounts
            const userA = await registerAndLogin(emailA);
            const userB = await registerAndLogin(emailB);
            const userC = await registerAndLogin(emailC);
            const userAdmin = await registerAndLogin(emailAdmin);
            createdAdminUserIds.push(userAdmin.userId);
            await dbPool.query(`UPDATE public.profiles SET role = 'admin' WHERE id = $1`, [userAdmin.userId]);

            // Create Group A & Group B as Owner A; invite Member B to Group A only
            const createGrpA = await httpRequest(`${ENDPOINTS.group}/api/groups`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userA.token}` },
                body: { name: `LmlGrpA-${suffix}`, description: "Location and Media E2E A" }
            });
            assert.equal(createGrpA.status, 201);
            const groupA = createGrpA.json?.data?.id;
            assert.ok(groupA);
            createdGroupIds.push(groupA);

            const createGrpB = await httpRequest(`${ENDPOINTS.group}/api/groups`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userA.token}` },
                body: { name: `LmlGrpB-${suffix}`, description: "Location and Media E2E B" }
            });
            assert.equal(createGrpB.status, 201);
            const groupB = createGrpB.json?.data?.id;
            assert.ok(groupB);
            createdGroupIds.push(groupB);

            const invRes = await httpRequest(`${ENDPOINTS.group}/api/groups/${groupA}/invitations`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userA.token}` },
                body: { invite_type: "LINK" }
            });
            assert.equal(invRes.status, 201);
            const inviteToken = new URL(invRes.json.data.invitation_link).searchParams.get("token");
            assert.ok(inviteToken);

            const joinRes = await httpRequest(`${ENDPOINTS.group}/api/invitations/join`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userB.token}` },
                body: { token: inviteToken }
            });
            assert.equal(joinRes.status, 200);

            // =========================================================================
            // 1-3. Location sharing start/update/stop, live retrieval, pins & authz
            // =========================================================================
            const outStartLoc = await httpRequest(`${ENDPOINTS.location}/location/start`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userC.token}` },
                body: { groupId: groupA, latitude: 12.9, longitude: 77.5, duration: 10 }
            });
            assert.equal(outStartLoc.status, 403);

            const outLiveLoc = await httpRequest(`${ENDPOINTS.location}/location/live/${groupA}`, {
                headers: { Authorization: `Bearer ${userC.token}` }
            });
            assert.equal(outLiveLoc.status, 403);

            const outPinCreate = await httpRequest(`${ENDPOINTS.location}/location/pin`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userC.token}` },
                body: { groupId: groupA, latitude: 12.9, longitude: 77.5, label: "Outsider" }
            });
            assert.equal(outPinCreate.status, 403);

            const startA = await httpRequest(`${ENDPOINTS.location}/location/start`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userA.token}` },
                body: { groupId: groupA, latitude: 12.9716, longitude: 77.5946, duration: 10 }
            });
            assert.equal(startA.status, 200);

            const updateA = await httpRequest(`${ENDPOINTS.location}/location/update`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userA.token}` },
                body: { groupId: groupA, latitude: 13.0, longitude: 77.6 }
            });
            assert.equal(updateA.status, 200);

            const liveB = await httpRequest(`${ENDPOINTS.location}/location/live/${groupA}`, {
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(liveB.status, 200);
            assert.equal(liveB.json?.data?.length, 1);
            assert.equal(liveB.json.data[0].user_id, userA.userId);
            assert.equal(liveB.json.data[0].latitude, 13.0);

            const pinA = await httpRequest(`${ENDPOINTS.location}/location/pin`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userA.token}` },
                body: { groupId: groupA, latitude: 13.01, longitude: 77.61, label: "Meetup Point" }
            });
            assert.equal(pinA.status, 201);
            const pinAId = pinA.json?.data?.id;
            assert.ok(pinAId);

            // Member B can list pins, cannot delete Owner A's pin
            const listPinsB = await httpRequest(`${ENDPOINTS.location}/location/pins/${groupA}`, {
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(listPinsB.status, 200);
            assert.equal(listPinsB.json?.data?.length, 1);

            const delPinByOther = await httpRequest(`${ENDPOINTS.location}/location/pin/${pinAId}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(delPinByOther.status, 404);

            // Stop Location A & delete Pin A
            const stopA = await httpRequest(`${ENDPOINTS.location}/location/stop`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${userA.token}` },
                body: { groupId: groupA }
            });
            assert.equal(stopA.status, 200);

            const liveAfterStop = await httpRequest(`${ENDPOINTS.location}/location/live/${groupA}`, {
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(liveAfterStop.status, 200);
            assert.equal(liveAfterStop.json?.data?.length, 0);

            const delPinA = await httpRequest(`${ENDPOINTS.location}/location/pin/${pinAId}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${userA.token}` }
            });
            assert.equal(delPinA.status, 200);

            // =========================================================================
            // 4-6. Media upload/retrieval, Group Media permissions, Profile Media gRPC
            // =========================================================================
            const pngBuffer = createSyntheticPng(4, 4);

            const outUpload = await uploadMultipartImage(groupA, userC.token, pngBuffer, "outsider.png");
            assert.equal(outUpload.status, 403);

            const outMediaList = await httpRequest(`${ENDPOINTS.media}/api/media/group/${groupA}`, {
                headers: { Authorization: `Bearer ${userC.token}` }
            });
            assert.equal(outMediaList.status, 403);

            const up1 = await uploadMultipartImage(groupA, userA.token, pngBuffer, "owner-a.png");
            assert.equal(up1.status, 201, `Media 1 upload failed: ${up1.text}`);
            const media1 = up1.json.data;
            createdMediaIds.push(media1.id);
            createdStoragePaths.push(media1.file_path, media1.thumbnail_path);

            const up2 = await uploadMultipartImage(groupA, userB.token, pngBuffer, "member-b.png");
            assert.equal(up2.status, 201, `Media 2 upload failed: ${up2.text}`);
            const media2 = up2.json.data;
            createdMediaIds.push(media2.id);
            createdStoragePaths.push(media2.file_path, media2.thumbnail_path);

            const up3 = await uploadMultipartImage(groupB, userA.token, pngBuffer, "group-b.png");
            assert.equal(up3.status, 201, `Media 3 upload failed: ${up3.text}`);
            const media3 = up3.json.data;
            createdMediaIds.push(media3.id);
            createdStoragePaths.push(media3.file_path, media3.thumbnail_path);

            // List Group A media + verify signed image/thumbnail URLs fetch HTTP 200 cleanly
            const listMediaA = await httpRequest(`${ENDPOINTS.media}/api/media/group/${groupA}`, {
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(listMediaA.status, 200);
            assert.equal(listMediaA.json?.count, 2);
            const firstItem = listMediaA.json.data[0];
            assert.ok(firstItem.imageUrl && firstItem.thumbnailUrl);
            assert.equal(await fetchStorageSignedUrlStatus(firstItem.imageUrl, localSupaUrl), 200);
            assert.equal(await fetchStorageSignedUrlStatus(firstItem.thumbnailUrl, localSupaUrl), 200);

            // Download signed URL & storage endpoint
            const dl1 = await httpRequest(`${ENDPOINTS.media}/api/media/download/${media1.id}`, {
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(dl1.status, 200);
            assert.ok(dl1.json?.data?.downloadUrl);
            assert.equal(await fetchStorageSignedUrlStatus(dl1.json.data.downloadUrl, localSupaUrl), 200);

            const outDl = await httpRequest(`${ENDPOINTS.media}/api/media/download/${media1.id}`, {
                headers: { Authorization: `Bearer ${userC.token}` }
            });
            assert.equal(outDl.status, 403);

            const storageRest = await httpRequest(`${ENDPOINTS.media}/api/media/group/${groupA}/storage`, {
                headers: { Authorization: `Bearer ${userA.token}` }
            });
            assert.equal(storageRest.status, 200);
            const expectedGroupABytes =
                Number(media1.file_size) + Number(media1.thumbnail_size) +
                Number(media2.file_size) + Number(media2.thumbnail_size);
            assert.equal(storageRest.json?.data?.totalBytes, expectedGroupABytes);

            // Populated Group -> Media gRPC reads + Profile Media gRPC mutations
            const mediaGrpcRes = await runInContainer("group-service", `
                import {
                    getGroupStorageUsage,
                    getGroupMediaCount,
                    getGroupMediaSummary,
                    getMemberStorageUsage,
                    getGroupMedia,
                    getGroupProfileMedia,
                    updateGroupProfileMedia,
                    deleteGroupProfileMedia,
                    closeMediaClient
                } from "/app/services/group-service/src/grpc/media.client.js";

                const gA = ${JSON.stringify(groupA)};
                const uA = ${JSON.stringify(userA.userId)};
                const m1 = ${JSON.stringify(media1.id)};
                const m3 = ${JSON.stringify(media3.id)};
                const out = {};

                try {
                    out.storage = await getGroupStorageUsage(gA, { requestId: "lml-grp-med-storage" });
                    out.count = await getGroupMediaCount(gA, { requestId: "lml-grp-med-count" });
                    out.summary = await getGroupMediaSummary(gA, { requestId: "lml-grp-med-summary" });
                    out.memberUsage = await getMemberStorageUsage(gA, uA, { requestId: "lml-grp-med-member" });
                    out.list = await getGroupMedia(gA, { requestId: "lml-grp-med-list" });

                    try {
                        await updateGroupProfileMedia(gA, m3, { requestId: "lml-grp-prof-cross" });
                    } catch (err) {
                        out.crossGroupUpdate = { statusCode: err.statusCode, code: err.code };
                    }

                    out.updateProfile = await updateGroupProfileMedia(gA, m1, { requestId: "lml-grp-prof-set" });
                    out.getProfileSet = await getGroupProfileMedia(gA, { requestId: "lml-grp-prof-get1" });
                    out.deleteProfile1 = await deleteGroupProfileMedia(gA, { requestId: "lml-grp-prof-del1" });
                    out.deleteProfile2 = await deleteGroupProfileMedia(gA, { requestId: "lml-grp-prof-del2" });
                    out.getProfileCleared = await getGroupProfileMedia(gA, { requestId: "lml-grp-prof-get2" });
                } finally {
                    closeMediaClient();
                }
                console.log("__RESULT__:" + JSON.stringify(out));
            `);

            const expectedMemberABytes = Number(media1.file_size) + Number(media1.thumbnail_size);
            assert.equal(Number(mediaGrpcRes.storage.total_bytes), expectedGroupABytes);
            assert.equal(mediaGrpcRes.count.count, 2);
            assert.equal(mediaGrpcRes.summary.media_count, 2);
            assert.equal(Number(mediaGrpcRes.memberUsage.total_bytes), expectedMemberABytes);
            assert.equal(mediaGrpcRes.list.media.length, 2);
            assert.equal(mediaGrpcRes.crossGroupUpdate.statusCode, 404);
            assert.equal(mediaGrpcRes.updateProfile.success, true);
            assert.equal(mediaGrpcRes.getProfileSet.media_id, media1.id);
            assert.ok(mediaGrpcRes.getProfileSet.file_url);
            assert.equal(mediaGrpcRes.deleteProfile1.success, true);
            assert.equal(mediaGrpcRes.deleteProfile2.success, true);
            assert.equal(mediaGrpcRes.getProfileCleared.media_id, "");

            // Member B cannot delete Owner A's media (403); Owner A CAN delete Member B's media (200)
            const memberDelOther = await httpRequest(`${ENDPOINTS.media}/api/media/${media1.id}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(memberDelOther.status, 403);

            const ownerDelMemberMedia = await httpRequest(`${ENDPOINTS.media}/api/media/${media2.id}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${userA.token}` }
            });
            assert.equal(ownerDelMemberMedia.status, 200);

            const del1 = await httpRequest(`${ENDPOINTS.media}/api/media/${media1.id}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${userA.token}` }
            });
            assert.equal(del1.status, 200);

            const del3 = await httpRequest(`${ENDPOINTS.media}/api/media/${media3.id}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${userA.token}` }
            });
            assert.equal(del3.status, 200);

            // =========================================================================
            // 7. Account Suspension & Reactivation (with active Location + Media/Messaging enforcement)
            // =========================================================================
            assert.equal(
                (await httpRequest(`${ENDPOINTS.location}/location/start`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userB.token}` },
                    body: { groupId: groupA, latitude: 12.95, longitude: 77.55, duration: 10 }
                })).status,
                200
            );
            assert.equal(
                (await httpRequest(`${ENDPOINTS.location}/location/pin`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${userB.token}` },
                    body: { groupId: groupA, latitude: 12.95, longitude: 77.55, label: "UserB Pin" }
                })).status,
                201
            );

            // Non-admin cannot reactivate; sole active admin cannot suspend self (409 LAST_ADMIN_LOCKOUT)
            const nonAdminReact = await httpRequest(`${ENDPOINTS.auth}/api/auth/account/${userB.userId}/reactivate`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${userA.token}` }
            });
            assert.equal(nonAdminReact.status, 403);

            const lastAdminSuspend = await httpRequest(`${ENDPOINTS.auth}/api/auth/account/suspend`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${userAdmin.token}` }
            });
            assert.equal(lastAdminSuspend.status, 409);
            assert.equal(lastAdminSuspend.json?.code, "LAST_ADMIN_LOCKOUT");

            // Member B suspends self -> StopUserLocationSharing removes live_locations, preserves pins
            const suspendB = await httpRequest(`${ENDPOINTS.auth}/api/auth/account/suspend`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.equal(suspendB.status, 200);
            assert.equal(suspendB.json?.data?.status, "suspended");

            const liveAfterSuspend = await dbPool.query(
                `SELECT count(*)::int AS cnt FROM location_service.live_locations WHERE user_id = $1`,
                [userB.userId]
            );
            const pinsAfterSuspend = await dbPool.query(
                `SELECT count(*)::int AS cnt FROM location_service.location_pins WHERE user_id = $1`,
                [userB.userId]
            );
            assert.equal(liveAfterSuspend.rows[0].cnt, 0);
            assert.equal(pinsAfterSuspend.rows[0].cnt, 1);

            // Suspended user blocked across Auth, Media, Messaging REST, and Socket.IO
            assert.equal(
                (await httpRequest(`${ENDPOINTS.auth}/api/auth/me`, {
                    headers: { Authorization: `Bearer ${userB.token}` }
                })).status,
                403
            );
            assert.equal(
                (await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: { email: emailB, password }
                })).status,
                403
            );
            const medSuspendedRes = await httpRequest(`${ENDPOINTS.media}/api/media/group/${groupA}`, {
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.ok(
                [401, 403].includes(medSuspendedRes.status),
                `Expected 401 or 403 from Media for suspended/banned user, got ${medSuspendedRes.status}`
            );
            const msgSuspendedRes = await httpRequest(`${ENDPOINTS.messaging}/api/messaging/conversations`, {
                headers: { Authorization: `Bearer ${userB.token}` }
            });
            assert.ok(
                [401, 403].includes(msgSuspendedRes.status),
                `Expected 401 or 403 from Messaging for suspended/banned user, got ${msgSuspendedRes.status}`
            );
            await assert.rejects(() => connectSocket(userB.token), /suspended|rejected|Authentication|Invalid/i);

            // Admin reactivates User B -> login & /me succeed again
            const reactivateB = await httpRequest(`${ENDPOINTS.auth}/api/auth/account/${userB.userId}/reactivate`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${userAdmin.token}` }
            });
            assert.equal(reactivateB.status, 200);
            assert.equal(reactivateB.json?.data?.status, "active");

            const reloginB = await httpRequest(`${ENDPOINTS.auth}/api/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: { email: emailB, password }
            });
            assert.equal(reloginB.status, 200);
            const freshTokenB = reloginB.json?.data?.session?.access_token;
            assert.ok(freshTokenB);
            assert.equal(
                (await httpRequest(`${ENDPOINTS.auth}/api/auth/me`, {
                    headers: { Authorization: `Bearer ${freshTokenB}` }
                })).status,
                200
            );

            // =========================================================================
            // 8. Account Deletion & Full Location Cleanup (live_locations + location_pins)
            // =========================================================================
            assert.equal(
                (await httpRequest(`${ENDPOINTS.location}/location/start`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json", Authorization: `Bearer ${freshTokenB}` },
                    body: { groupId: groupA, latitude: 12.96, longitude: 77.56, duration: 10 }
                })).status,
                200
            );

            const delAccountB = await httpRequest(`${ENDPOINTS.auth}/api/auth/account`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${freshTokenB}` }
            });
            assert.equal(delAccountB.status, 200, `Account delete failed: ${delAccountB.text}`);
            assertNoSensitiveLeak(delAccountB.text);

            const [liveAfterDel, pinsAfterDel, profAfterDel] = await Promise.all([
                dbPool.query(`SELECT count(*)::int AS cnt FROM location_service.live_locations WHERE user_id = $1`, [userB.userId]),
                dbPool.query(`SELECT count(*)::int AS cnt FROM location_service.location_pins WHERE user_id = $1`, [userB.userId]),
                dbPool.query(`SELECT count(*)::int AS cnt FROM public.profiles WHERE id = $1`, [userB.userId])
            ]);
            assert.equal(liveAfterDel.rows[0].cnt, 0);
            assert.equal(pinsAfterDel.rows[0].cnt, 0);
            assert.equal(profAfterDel.rows[0].cnt, 0);
        } finally {
            // Best-effort cleanup for any test-created objects/rows/users
            const nonNullPaths = createdStoragePaths.filter(Boolean);
            if (nonNullPaths.length > 0) {
                await adminSupabase.storage.from("circle-up").remove(nonNullPaths).catch(() => {});
            }
            for (const mid of createdMediaIds) {
                await dbPool.query(`DELETE FROM public.group_profile_media WHERE media_id = $1`, [mid]).catch(() => {});
                await dbPool.query(`DELETE FROM public.media WHERE id = $1`, [mid]).catch(() => {});
            }
            for (const gid of createdGroupIds) {
                await dbPool.query(`DELETE FROM location_service.live_locations WHERE group_id = $1`, [gid]).catch(() => {});
                await dbPool.query(`DELETE FROM location_service.location_pins WHERE group_id = $1`, [gid]).catch(() => {});
                await dbPool.query(`DELETE FROM group_service.groups WHERE id = $1`, [gid]).catch(() => {});
                await dbPool.query(`DELETE FROM group_service.location_cleanup_outbox WHERE group_id = $1`, [gid]).catch(() => {});
            }
            for (const adminUid of createdAdminUserIds) {
                // Only demote disposable circleup-lml-admin-* test profile so baseline admin count stays untouched
                const client = await dbPool.connect();
                try {
                    await client.query("BEGIN");
                    await client.query("SET LOCAL session_replication_role = replica");
                    await client.query(`UPDATE public.profiles SET role = 'user' WHERE id = $1`, [adminUid]);
                    await client.query("COMMIT");
                } catch {
                    await client.query("ROLLBACK").catch(() => {});
                } finally {
                    client.release();
                }
            }
            for (const uid of createdUserIds) {
                const { data } = await adminSupabase.auth.admin.getUserById(uid).catch(() => ({ data: null }));
                if (data?.user?.email && data.user.email.startsWith("circleup-lml-")) {
                    await adminSupabase.auth.admin.deleteUser(uid).catch(() => {});
                }
            }

            const after = await snapshotCounts(dbPool);
            await dbPool.end();
            assert.deepEqual(after, baseline, "Local DB & Storage baseline row counts must remain unchanged after cleanup");
        }
    }
);
