import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.NODE_ENV = "test";
process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SECRET_KEY ||= "sb_secret_test_placeholder";

const { createApp } = await import(`${SERVICE_DIR}/src/app.js`);
const { createAuthenticateUser } = await import(`${SERVICE_DIR}/src/middleware/auth.middleware.js`);
const { createMediaAuthorization } = await import(`${SERVICE_DIR}/src/middleware/authorization.middleware.js`);
const { createMediaControllers } = await import(`${SERVICE_DIR}/src/controllers/mediaController.js`);
const { AppError } = await import(`${SERVICE_DIR}/src/utils/grpcUtils.js`);

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const OWNER_A = "33333333-3333-4333-8333-333333333333";
const SUSPENDED_USER = "44444444-4444-4444-8444-444444444444";

const GROUP_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const MEDIA_A_BY_USER_A = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";
const MEDIA_B_BY_USER_B = "cccccccc-cccc-4ccc-8ccc-ccccccccccc2";
const MISSING_MEDIA = "cccccccc-cccc-4ccc-8ccc-ccccccccccc9";

const VALID_TOKEN_USER_A = "jwt-user-a";
const VALID_TOKEN_USER_B = "jwt-user-b";
const VALID_TOKEN_OWNER_A = "jwt-owner-a";
const VALID_TOKEN_SUSPENDED = "jwt-suspended";
const EXPIRED_TOKEN = "jwt-expired";
const INVALID_TOKEN = "jwt-invalid";

// Minimal valid 1x1 PNG buffer so file-type accepts uploaded image in isolated tests
const TINY_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
);

const mediaStore = new Map([
    [MEDIA_A_BY_USER_A, {
        id: MEDIA_A_BY_USER_A,
        group_id: GROUP_A,
        uploaded_by: USER_A,
        file_path: `${GROUP_A}/photo-a.png`,
        file_name: "photo-a.png"
    }],
    [MEDIA_B_BY_USER_B, {
        id: MEDIA_B_BY_USER_B,
        group_id: GROUP_B,
        uploaded_by: USER_B,
        file_path: `${GROUP_B}/photo-b.png`,
        file_name: "photo-b.png"
    }]
]);

// Group membership fixtures:
// GROUP_A -> USER_A (MEMBER), OWNER_A (OWNER); USER_B is NOT in GROUP_A
// GROUP_B -> USER_B (MEMBER); USER_A is NOT in GROUP_B
const groupMemberships = new Map([
    [`${GROUP_A}:${USER_A}`, "MEMBER"],
    [`${GROUP_A}:${OWNER_A}`, "OWNER"],
    [`${GROUP_B}:${USER_B}`, "MEMBER"]
]);

let serviceCalls = [];
let grpcMode = "normal"; // normal | auth_unavailable | group_unavailable

const tokenMap = new Map([
    [VALID_TOKEN_USER_A, USER_A],
    [VALID_TOKEN_USER_B, USER_B],
    [VALID_TOKEN_OWNER_A, OWNER_A],
    [VALID_TOKEN_SUSPENDED, SUSPENDED_USER]
]);

const authenticateUser = createAuthenticateUser({
    verifyToken: async (token) => {
        if (token === EXPIRED_TOKEN) {
            return { data: { user: null }, error: { message: "JWT expired" } };
        }
        const id = tokenMap.get(token);
        if (!id) {
            return { data: { user: null }, error: { message: "Invalid JWT" } };
        }
        return { data: { user: { id, email: `${id}@example.test` } }, error: null };
    },
    checkUserStatus: async (userId) => {
        if (grpcMode === "auth_unavailable") {
            throw new AppError(503, "AUTH_UNAVAILABLE", "Auth service is currently unavailable");
        }
        if (userId === SUSPENDED_USER) {
            return { exists: true, active: false };
        }
        return { exists: true, active: true };
    }
});

const fakeGroupClient = {
    checkMembership: async (groupId, userId, token) => {
        if (grpcMode === "group_unavailable") {
            throw new AppError(503, "GROUP_UNAVAILABLE", "Group service is currently unavailable");
        }
        if (tokenMap.get(token) !== userId) {
            throw new AppError(401, "GROUP_AUTHENTICATION_FAILED", "Group service authentication failed");
        }
        const role = groupMemberships.get(`${groupId}:${userId}`);
        return { is_member: Boolean(role), role: role || "" };
    },
    checkGroupPermission: async (groupId, userId, permission, token) => {
        if (grpcMode === "group_unavailable") {
            throw new AppError(503, "GROUP_UNAVAILABLE", "Group service is currently unavailable");
        }
        if (tokenMap.get(token) !== userId) {
            throw new AppError(401, "GROUP_AUTHENTICATION_FAILED", "Group service authentication failed");
        }
        const role = groupMemberships.get(`${groupId}:${userId}`);
        if (!role) {
            return { allowed: false };
        }
        const perms = role === "OWNER"
            ? ["MEDIA_UPLOAD", "MEDIA_VIEW", "MEDIA_DELETE"]
            : ["MEDIA_UPLOAD", "MEDIA_VIEW"];
        return { allowed: perms.includes(permission) };
    }
};

const fakeMediaService = {
    getMediaById: async (mediaId) => mediaStore.get(mediaId) ?? null,
    uploadImage: async (file, groupId, uploadedBy) => {
        serviceCalls.push(["uploadImage", groupId, uploadedBy]);
        return {
            id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            group_id: groupId,
            uploaded_by: uploadedBy,
            file_name: file.originalname
        };
    },
    getGroupMedia: async (groupId) => {
        serviceCalls.push(["getGroupMedia", groupId]);
        return [...mediaStore.values()]
            .filter((item) => item.group_id === groupId)
            .map((item) => ({
                ...item,
                imageUrl: `https://signed.example/${item.file_path}`,
                thumbnailUrl: null
            }));
    },
    getMediaDownloadUrl: async (mediaId, existingMedia) => {
        serviceCalls.push(["getMediaDownloadUrl", mediaId]);
        const media = existingMedia ?? mediaStore.get(mediaId);
        return {
            mediaId: media.id,
            fileName: media.file_name,
            downloadUrl: `https://signed.example/download/${media.file_path}`
        };
    },
    deleteMedia: async (mediaId, existingMedia) => {
        serviceCalls.push(["deleteMedia", mediaId]);
        const media = existingMedia ?? mediaStore.get(mediaId);
        return {
            mediaId: media.id,
            fileName: media.file_name
        };
    },
    getGroupStorageUsage: async (groupId) => {
        serviceCalls.push(["getGroupStorageUsage", groupId]);
        return { groupId, totalBytes: 1234, totalKB: 1.21, totalMB: 0 };
    }
};

const authorization = createMediaAuthorization({
    groupClient: fakeGroupClient,
    mediaService: fakeMediaService
});

const controllers = createMediaControllers(fakeMediaService);

const app = createApp({
    authenticateUser,
    authorization,
    controllers
});

let server;
let baseUrl;

before(async () => {
    server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}/api/media`;
});

after(async () => {
    if (server?.listening) {
        await new Promise((resolve) => server.close(resolve));
    }
});

async function callJson(routePath, { method = "GET", headers = {}, body } = {}) {
    const res = await fetch(`${baseUrl}${routePath}`, {
        method,
        headers,
        body
    });
    const text = await res.text();
    return {
        status: res.status,
        text,
        json: text ? JSON.parse(text) : null
    };
}

function buildUploadForm({ groupId, uploadedBy, includeFile = true } = {}) {
    const form = new FormData();
    if (groupId !== undefined) {
        form.append("groupId", groupId);
    }
    if (uploadedBy !== undefined) {
        form.append("uploadedBy", uploadedBy);
    }
    if (includeFile) {
        form.append("image", new Blob([TINY_PNG], { type: "image/png" }), "test.png");
    }
    return form;
}

test("Media REST rejects missing, malformed, expired, and invalid JWTs across all protected routes", async () => {
    serviceCalls = [];
    grpcMode = "normal";

    const routes = [
        { method: "POST", path: "/upload", body: () => buildUploadForm({ groupId: GROUP_A }) },
        { method: "GET", path: `/group/${GROUP_A}` },
        { method: "GET", path: `/group/${GROUP_A}/storage` },
        { method: "GET", path: `/download/${MEDIA_A_BY_USER_A}` },
        { method: "DELETE", path: `/${MEDIA_A_BY_USER_A}` }
    ];

    const badHeaders = [
        {},
        { Authorization: "Basic dXNlcjpwYXNz" },
        { Authorization: "Bearer" },
        { Authorization: `Bearer ${INVALID_TOKEN}` },
        { Authorization: `Bearer ${EXPIRED_TOKEN}` }
    ];

    for (const route of routes) {
        for (const headers of badHeaders) {
            const body = route.body ? route.body() : undefined;
            const res = await callJson(route.path, { method: route.method, headers, body });
            assert.equal(
                res.status,
                401,
                `${route.method} ${route.path} with ${headers.Authorization ?? "no auth"} expected 401, got ${res.status}: ${res.text}`
            );
            assert.equal(res.json?.success, false);
            assert.ok(!res.text.includes("signed.example"), "Must never expose signed URLs");
        }
    }

    assert.equal(serviceCalls.length, 0, "No media service business method should run without auth");
});

test("Media REST rejects suspended users and fails closed when Auth/Group gRPC is unavailable", async () => {
    serviceCalls = [];
    grpcMode = "normal";

    const suspendedRes = await callJson(`/group/${GROUP_A}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_SUSPENDED}` }
    });
    assert.equal(suspendedRes.status, 403);

    grpcMode = "auth_unavailable";
    const authDownRes = await callJson(`/group/${GROUP_A}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(authDownRes.status, 503);

    grpcMode = "group_unavailable";
    const groupDownRes = await callJson(`/group/${GROUP_A}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(groupDownRes.status, 503);
    grpcMode = "normal";

    assert.equal(serviceCalls.length, 0);
});

test("Media REST rejects invalid UUIDs and uploader identity spoofing", async () => {
    serviceCalls = [];
    grpcMode = "normal";

    const badGroupList = await callJson("/group/not-a-uuid", {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(badGroupList.status, 400);

    const badStorage = await callJson("/group/not-a-uuid/storage", {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(badStorage.status, 400);

    const badDownload = await callJson("/download/not-a-uuid", {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(badDownload.status, 400);

    const badDelete = await callJson("/not-a-uuid", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(badDelete.status, 400);

    // Spoofing uploadedBy as USER_B while authenticated as USER_A must be rejected
    const spoofUpload = await callJson("/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` },
        body: buildUploadForm({ groupId: GROUP_A, uploadedBy: USER_B })
    });
    assert.equal(spoofUpload.status, 403);

    assert.equal(serviceCalls.length, 0);
});

test("Media REST blocks non-members and cross-group access across upload, list, storage, download, and delete", async () => {
    serviceCalls = [];
    grpcMode = "normal";

    // USER_B belongs to GROUP_B, NOT GROUP_A
    const unauthUpload = await callJson("/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_B}` },
        body: buildUploadForm({ groupId: GROUP_A })
    });
    assert.equal(unauthUpload.status, 403);

    const crossGroupList = await callJson(`/group/${GROUP_A}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_B}` }
    });
    assert.equal(crossGroupList.status, 403);
    assert.ok(!crossGroupList.text.includes("signed.example"));

    const crossGroupStorage = await callJson(`/group/${GROUP_A}/storage`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_B}` }
    });
    assert.equal(crossGroupStorage.status, 403);
    assert.ok(!crossGroupStorage.text.includes("1234"));

    const crossGroupDownload = await callJson(`/download/${MEDIA_A_BY_USER_A}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_B}` }
    });
    assert.equal(crossGroupDownload.status, 403);
    assert.ok(!crossGroupDownload.text.includes("signed.example"));

    const crossGroupDelete = await callJson(`/${MEDIA_A_BY_USER_A}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_B}` }
    });
    assert.equal(crossGroupDelete.status, 403);

    // Non-existent media returns clean 404 without internal DB leak
    const notFoundDownload = await callJson(`/download/${MISSING_MEDIA}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(notFoundDownload.status, 404);

    assert.equal(serviceCalls.length, 0);
});

test("Media REST allows authorized group members/owners and enforces ownership/role rules for deletion", async () => {
    serviceCalls = [];
    grpcMode = "normal";

    // Upload by GROUP_A member succeeds and binds uploadedBy to req.user.id automatically
    const uploadRes = await callJson("/upload", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` },
        body: buildUploadForm({ groupId: GROUP_A })
    });
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.json?.data?.uploaded_by, USER_A);

    // Group media list & storage & download succeed for GROUP_A member
    const listRes = await callJson(`/group/${GROUP_A}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json?.count, 1);

    const storageRes = await callJson(`/group/${GROUP_A}/storage`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(storageRes.status, 200);
    assert.equal(storageRes.json?.data?.totalBytes, 1234);

    const downloadRes = await callJson(`/download/${MEDIA_A_BY_USER_A}`, {
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(downloadRes.status, 200);
    assert.ok(downloadRes.json?.data?.downloadUrl);

    // Delete by OWNER_A of GROUP_A succeeds for MEDIA_A_BY_USER_A (MEDIA_DELETE permission)
    const ownerDelete = await callJson(`/${MEDIA_A_BY_USER_A}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${VALID_TOKEN_OWNER_A}` }
    });
    assert.equal(ownerDelete.status, 200);

    // Delete by non-uploader regular member without MEDIA_DELETE fails with 403
    mediaStore.set("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        group_id: GROUP_A,
        uploaded_by: OWNER_A,
        file_path: `${GROUP_A}/owner-photo.png`,
        file_name: "owner-photo.png"
    });
    const memberDeleteOther = await callJson("/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(memberDeleteOther.status, 403);

    // Delete own upload by uploader who is still an active member succeeds
    const ownerDeleteSelf = await callJson(`/${MEDIA_A_BY_USER_A}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${VALID_TOKEN_USER_A}` }
    });
    assert.equal(ownerDeleteSelf.status, 200);
});
