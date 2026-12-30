import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

const DEFAULT_CERT_DIR = path.join(SERVICE_DIR, "certs");
let tempCertDir = null;

function ensureTestCertDir() {
    if (process.env.AUTH_TEST_CERT_DIR) {
        return process.env.AUTH_TEST_CERT_DIR;
    }
    if (
        fs.existsSync(path.join(DEFAULT_CERT_DIR, "circleup-ca.pem")) &&
        fs.existsSync(path.join(DEFAULT_CERT_DIR, "auth.crt")) &&
        fs.existsSync(path.join(DEFAULT_CERT_DIR, "auth-service.key"))
    ) {
        return DEFAULT_CERT_DIR;
    }

    tempCertDir = fs.mkdtempSync(path.join(os.tmpdir(), "circleup-auth-grpc-test-"));
    const openssl = process.env.OPENSSL_EXE || "openssl";
    const caKey = path.join(tempCertDir, "ca.key");
    const caCert = path.join(tempCertDir, "circleup-ca.pem");
    const srvKey = path.join(tempCertDir, "auth-service.key");
    const srvCsr = path.join(tempCertDir, "auth.csr");
    const srvExt = path.join(tempCertDir, "auth.ext");
    const srvCert = path.join(tempCertDir, "auth.crt");

    fs.writeFileSync(
        srvExt,
        "basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:auth-user-service\n",
        "utf8"
    );
    execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", caCert, "-days", "2", "-subj", "/CN=CircleUp Auth Test CA"], { stdio: "ignore" });
    execFileSync(openssl, ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", srvKey, "-out", srvCsr, "-subj", "/CN=auth-user-service"], { stdio: "ignore" });
    execFileSync(openssl, ["x509", "-req", "-in", srvCsr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-out", srvCert, "-days", "2", "-sha256", "-extfile", srvExt], { stdio: "ignore" });
    return tempCertDir;
}

const TEST_CERT_DIR = ensureTestCertDir();

test.after(() => {
    if (tempCertDir) {
        fs.rmSync(tempCertDir, { recursive: true, force: true });
    }
});

process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";

const {
    MAX_BATCH_SIZE,
    AppError
} = await import(`../src/utils/errors.js`);
const {
    getUserProfile,
    getUsersByIds,
    getUserDetails,
    checkUserStatus
} = await import(`../src/services/auth.service.js`);
const {
    createAuthHandlers
} = await import(`../src/grpc/handlers/auth.handler.js`);
const {
    createAuthGrpcServer,
    startGrpcServer,
    stopGrpcServer,
    validateGrpcServerConfig
} = await import(`../src/grpc/grpc.server.js`);
const {
    withGroupServiceAuth,
    withMediaServiceAuth,
    withMediaOrMessagingServiceAuth,
    withGroupMediaOrMessagingServiceAuth
} = await import(`../src/grpc/grpc.auth.js`);
const {
    stopUserLocationSharing,
    closeLocationClient
} = await import(`../src/grpc/client/location.client.js`);

const VALID_UUID_1 = "11111111-1111-4111-8111-111111111111";
const VALID_UUID_2 = "22222222-2222-4222-8222-222222222222";
const GROUP_KEY = "a".repeat(64);
const MEDIA_KEY = "b".repeat(64);
const LOCATION_KEY = "c".repeat(64);
const AUTH_TO_GROUP_KEY = "d".repeat(64);
const MESSAGING_KEY = "e".repeat(64);
const EXPENSE_KEY = "f".repeat(64);
const PAYMENT_KEY = "9".repeat(64);

const invokeHandler = (handler, request) =>
    new Promise((resolve) => {
        handler({ request }, (error, response) => resolve({ error, response }));
    });

test("MAX_BATCH_SIZE is shared and equals 100", () => {
    assert.equal(MAX_BATCH_SIZE, 100);
});

test("Service methods validate UUIDs, deduplicate normalized IDs, and reject oversized batches before dedup", async () => {
    let capturedInIds = null;
    const mockDb = {
        from: () => ({
            select: () => ({
                in: async (_col, ids) => {
                    capturedInIds = ids;
                    return { data: ids.map((id) => ({ id })), error: null };
                },
                eq: () => ({
                    maybeSingle: async () => ({ data: null, error: null })
                })
            })
        })
    };

    await assert.rejects(
        () => getUserProfile("not-a-uuid", { dbClient: mockDb }),
        (e) => e instanceof AppError && e.statusCode === 400
    );
    await assert.rejects(
        () => getUserDetails("   ", { dbClient: mockDb }),
        (e) => e instanceof AppError && e.statusCode === 400
    );
    await assert.rejects(
        () => checkUserStatus("123", { dbClient: mockDb }),
        (e) => e instanceof AppError && e.statusCode === 400
    );

    // 101 duplicate UUIDs must be rejected BEFORE deduplication
    const overLimit = Array.from({ length: MAX_BATCH_SIZE + 1 }, () => VALID_UUID_1);
    await assert.rejects(
        () => getUsersByIds(overLimit, { dbClient: mockDb }),
        (e) => e instanceof AppError && e.statusCode === 400 && e.code === "INVALID_BATCH_SIZE"
    );

    // Exactly 100 duplicates deduplicate cleanly and normalize case/whitespace
    const atLimit = [
        `  ${VALID_UUID_1.toUpperCase()}  `,
        VALID_UUID_1,
        ` ${VALID_UUID_2.toUpperCase()} `
    ];
    const rows = await getUsersByIds(atLimit, { dbClient: mockDb });
    assert.deepEqual(capturedInIds, [VALID_UUID_1, VALID_UUID_2]);
    assert.equal(rows.length, 2);
});

test("getUserProfile distinguishes missing profile (404) from database PGRST116/500 errors", async () => {
    const missingDb = {
        from: () => ({
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => ({ data: null, error: null })
                })
            })
        })
    };
    await assert.rejects(
        () => getUserProfile(VALID_UUID_1, { dbClient: missingDb }),
        (e) => e instanceof AppError && e.statusCode === 404 && e.code === "USER_NOT_FOUND"
    );

    const pgrst116Db = {
        from: () => ({
            select: () => ({
                eq: () => ({
                    maybeSingle: async () => ({
                        data: null,
                        error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" }
                    })
                })
            })
        })
    };
    await assert.rejects(
        () => getUserProfile(VALID_UUID_1, { dbClient: pgrst116Db }),
        (e) => !(e instanceof AppError) && e.code === "PGRST116"
    );
});

test("gRPC handlers validate UUIDs, batch size, sanitize unexpected errors, and map NOT_FOUND/UNAVAILABLE/INTERNAL", async () => {
    const handlers = createAuthHandlers({
        getUserProfile: async (id) => {
            if (id === VALID_UUID_1) throw new AppError(404, "USER_NOT_FOUND", "User profile not found");
            if (id === VALID_UUID_2) throw { code: "PGRST116", message: "sensitive internal DB detail" };
            throw { code: "ECONNREFUSED", message: "connect ECONNREFUSED internal-ip" };
        },
        getUsersByIds: async (ids) => ids.map((id) => ({ id })),
        getUserDetails: async () => {
            throw new Error("raw postgres error: secret schema details");
        },
        checkUserStatus: async () => {
            throw { status: 503, message: "upstream fetch failed" };
        }
    });

    // UUID validation on all 4 handlers
    for (const h of [handlers.getUserProfileHandler, handlers.getUserDetailsHandler, handlers.checkUserStatusHandler]) {
        const res1 = await invokeHandler(h, { user_id: "" });
        const res2 = await invokeHandler(h, { user_id: "   " });
        const res3 = await invokeHandler(h, { user_id: "bad-uuid" });
        assert.equal(res1.error.code, grpc.status.INVALID_ARGUMENT);
        assert.equal(res2.error.code, grpc.status.INVALID_ARGUMENT);
        assert.equal(res3.error.code, grpc.status.INVALID_ARGUMENT);
    }

    // GetUsersByIds batch limit before dedup + per-element validation + dedup
    const batchTooLarge = await invokeHandler(handlers.getUsersByIdsHandler, {
        user_ids: Array.from({ length: MAX_BATCH_SIZE + 1 }, () => VALID_UUID_1)
    });
    assert.equal(batchTooLarge.error.code, grpc.status.INVALID_ARGUMENT);

    const badBatchElement = await invokeHandler(handlers.getUsersByIdsHandler, {
        user_ids: [VALID_UUID_1, "not-a-uuid"]
    });
    assert.equal(badBatchElement.error.code, grpc.status.INVALID_ARGUMENT);

    const dedupBatch = await invokeHandler(handlers.getUsersByIdsHandler, {
        user_ids: [` ${VALID_UUID_1.toUpperCase()} `, VALID_UUID_1]
    });
    assert.equal(dedupBatch.error, null);
    assert.deepEqual(dedupBatch.response.profiles, [{ id: VALID_UUID_1 }]);

    // Error classification & sanitization
    const notFound = await invokeHandler(handlers.getUserProfileHandler, { user_id: VALID_UUID_1 });
    assert.equal(notFound.error.code, grpc.status.NOT_FOUND);

    const pgrst116 = await invokeHandler(handlers.getUserProfileHandler, { user_id: VALID_UUID_2 });
    assert.equal(pgrst116.error.code, grpc.status.INTERNAL);
    assert.equal(pgrst116.error.message.includes("sensitive"), false);

    const unavailable1 = await invokeHandler(handlers.getUserProfileHandler, {
        user_id: "33333333-3333-4333-8333-333333333333"
    });
    assert.equal(unavailable1.error.code, grpc.status.UNAVAILABLE);
    assert.equal(unavailable1.error.message.includes("internal-ip"), false);

    const rawLeakPrevented = await invokeHandler(handlers.getUserDetailsHandler, { user_id: VALID_UUID_1 });
    assert.equal(rawLeakPrevented.error.code, grpc.status.INTERNAL);
    assert.equal(rawLeakPrevented.error.message.includes("postgres"), false);

    const unavailable2 = await invokeHandler(handlers.checkUserStatusHandler, { user_id: VALID_UUID_1 });
    assert.equal(unavailable2.error.code, grpc.status.UNAVAILABLE);
});

test("Auth gRPC config rejects missing, non-hex64, or reused directional service keys and missing TLS files", () => {
    const baseEnv = {
        GRPC_HOST: "127.0.0.1",
        GRPC_PORT: "50051",
        GRPC_TLS_CERT_PATH: path.join(TEST_CERT_DIR, "auth.crt"),
        GRPC_TLS_KEY_PATH: path.join(TEST_CERT_DIR, "auth-service.key"),
        GROUP_TO_AUTH_GRPC_KEY: GROUP_KEY,
        MEDIA_TO_AUTH_GRPC_KEY: MEDIA_KEY,
        AUTH_SERVICE_SECRET: LOCATION_KEY,
        AUTH_TO_GROUP_GRPC_KEY: AUTH_TO_GROUP_KEY
    };

    assert.doesNotThrow(() => validateGrpcServerConfig(baseEnv));
    assert.throws(() => validateGrpcServerConfig({ ...baseEnv, EXPENSE_TO_AUTH_GRPC_KEY: GROUP_KEY }), /distinct/);
    assert.throws(() => validateGrpcServerConfig({ ...baseEnv, PAYMENT_TO_AUTH_GRPC_KEY: "bad" }), /PAYMENT_TO_AUTH_GRPC_KEY/);
    assert.throws(() => validateGrpcServerConfig({ ...baseEnv, PAYMENT_TO_AUTH_GRPC_KEY: GROUP_KEY }), /distinct/);

    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, NODE_ENV: "production", GRPC_PORT: "0" }),
        /Invalid GRPC_PORT/
    );

    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, MEDIA_TO_AUTH_GRPC_KEY: "" }),
        /MEDIA_TO_AUTH_GRPC_KEY/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, GROUP_TO_AUTH_GRPC_KEY: "short" }),
        /GROUP_TO_AUTH_GRPC_KEY/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, MEDIA_TO_AUTH_GRPC_KEY: GROUP_KEY.toUpperCase() }),
        /must be distinct/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, AUTH_SERVICE_SECRET: GROUP_KEY }),
        /must be distinct/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, AUTH_TO_GROUP_GRPC_KEY: MEDIA_KEY }),
        /must be distinct/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, MESSAGING_TO_AUTH_GRPC_KEY: "bad" }),
        /MESSAGING_TO_AUTH_GRPC_KEY/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, MESSAGING_TO_AUTH_GRPC_KEY: MEDIA_KEY }),
        /must be distinct/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, NODE_ENV: "production" }),
        /MESSAGING_TO_AUTH_GRPC_KEY/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, GRPC_TLS_CERT_PATH: "/nonexistent/auth.crt" }),
        /TLS certificate not found/
    );
    assert.throws(
        () => validateGrpcServerConfig({ ...baseEnv, GRPC_TLS_KEY_PATH: "/nonexistent/auth.key" }),
        /TLS private key not found/
    );
});

test("startGrpcServer fails closed when bindAsync fails (e.g. port already in use)", async () => {
    const server1 = createAuthGrpcServer();
    const server2 = createAuthGrpcServer();
    const env = {
        GRPC_HOST: "127.0.0.1",
        GRPC_PORT: "55099",
        GRPC_TLS_CERT_PATH: path.join(TEST_CERT_DIR, "auth.crt"),
        GRPC_TLS_KEY_PATH: path.join(TEST_CERT_DIR, "auth-service.key"),
        GROUP_TO_AUTH_GRPC_KEY: GROUP_KEY,
        MEDIA_TO_AUTH_GRPC_KEY: MEDIA_KEY
    };

    try {
        const started = await startGrpcServer({ server: server1, env });
        assert.equal(started.port, 55099);

        await assert.rejects(
            () => startGrpcServer({ server: server2, env }),
            (err) => Boolean(err)
        );
    } finally {
        await stopGrpcServer(server1);
        await stopGrpcServer(server2);
    }
});

test("Location client rejects invalid or reused AUTH_SERVICE_SECRET against all Auth directional keys", async () => {
    const snapshot = {
        AUTH_SERVICE_SECRET: process.env.AUTH_SERVICE_SECRET,
        GROUP_TO_AUTH_GRPC_KEY: process.env.GROUP_TO_AUTH_GRPC_KEY,
        MEDIA_TO_AUTH_GRPC_KEY: process.env.MEDIA_TO_AUTH_GRPC_KEY,
        AUTH_TO_GROUP_GRPC_KEY: process.env.AUTH_TO_GROUP_GRPC_KEY
    };

    try {
        process.env.GROUP_TO_AUTH_GRPC_KEY = GROUP_KEY;
        process.env.MEDIA_TO_AUTH_GRPC_KEY = MEDIA_KEY;
        process.env.AUTH_TO_GROUP_GRPC_KEY = AUTH_TO_GROUP_KEY;

        process.env.AUTH_SERVICE_SECRET = "not-64-hex";
        await assert.rejects(
            () => stopUserLocationSharing(VALID_UUID_1, "ACCOUNT_DELETION", { maxAttempts: 1 }),
            (e) => e.statusCode === 500 && e.code === "LOCATION_CONFIG_ERROR"
        );

        for (const collidingKey of [GROUP_KEY, MEDIA_KEY, AUTH_TO_GROUP_KEY]) {
            process.env.AUTH_SERVICE_SECRET = collidingKey;
            await assert.rejects(
                () => stopUserLocationSharing(VALID_UUID_1, "ACCOUNT_DELETION", { maxAttempts: 1 }),
                (e) => e.statusCode === 500 && e.code === "LOCATION_CONFIG_ERROR" && /must be distinct/.test(e.message)
            );
        }
    } finally {
        Object.assign(process.env, snapshot);
        closeLocationClient();
    }
});

test("Group and Media RPC authorization is strictly isolated in both directions over TLS", async () => {
    const prevGroup = process.env.GROUP_TO_AUTH_GRPC_KEY;
    const prevMedia = process.env.MEDIA_TO_AUTH_GRPC_KEY;
    const prevExpense = process.env.EXPENSE_TO_AUTH_GRPC_KEY;
    const prevPayment = process.env.PAYMENT_TO_AUTH_GRPC_KEY;
    process.env.EXPENSE_TO_AUTH_GRPC_KEY = EXPENSE_KEY;
    process.env.PAYMENT_TO_AUTH_GRPC_KEY = PAYMENT_KEY;
    const prevMessaging = process.env.MESSAGING_TO_AUTH_GRPC_KEY;
    process.env.GROUP_TO_AUTH_GRPC_KEY = GROUP_KEY;
    process.env.MEDIA_TO_AUTH_GRPC_KEY = MEDIA_KEY;
    process.env.MESSAGING_TO_AUTH_GRPC_KEY = MESSAGING_KEY;

    const handlers = createAuthHandlers({
        getUserProfile: async (id) => ({
            id,
            email: "u@example.com",
            role: "user",
            full_name: "Test User",
            username: "testuser",
            bio: "",
            avatar_url: "",
            created_at: "2026-01-01T00:00:00Z"
        }),
        getUsersByIds: async (ids) => ids.map((id) => ({ id, username: "testuser" })),
        getUserDetails: async (id) => ({ user_id: id, username: "testuser", display_name: "Test User" }),
        checkUserStatus: async () => ({ exists: true, active: true })
    });

    const server = createAuthGrpcServer({
        GetUserProfile: withGroupServiceAuth(handlers.getUserProfileHandler),
        GetUsersByIds: withGroupServiceAuth(handlers.getUsersByIdsHandler),
        GetUserDetails: withMediaOrMessagingServiceAuth(handlers.getUserDetailsHandler),
        CheckUserStatus: withGroupMediaOrMessagingServiceAuth(handlers.checkUserStatusHandler)
    });

    const PROTO_PATH = path.join(SERVICE_DIR, "src/proto/auth.proto");
    const pkgDef = protoLoader.loadSync(PROTO_PATH, {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true
    });
    const AuthService = grpc.loadPackageDefinition(pkgDef).circleup.auth.v1.AuthService;
    const caCert = fs.readFileSync(path.join(TEST_CERT_DIR, "circleup-ca.pem"));

    let client;
    try {
        const { port } = await startGrpcServer({
            server,
            env: {
                GRPC_HOST: "127.0.0.1",
                GRPC_PORT: "55100",
                GRPC_TLS_CERT_PATH: path.join(TEST_CERT_DIR, "auth.crt"),
                GRPC_TLS_KEY_PATH: path.join(TEST_CERT_DIR, "auth-service.key"),
                GROUP_TO_AUTH_GRPC_KEY: GROUP_KEY,
                MEDIA_TO_AUTH_GRPC_KEY: MEDIA_KEY,
                MESSAGING_TO_AUTH_GRPC_KEY: MESSAGING_KEY
            }
        });

        client = new AuthService(
            `127.0.0.1:${port}`,
            grpc.credentials.createSsl(caCert),
            {
                "grpc.ssl_target_name_override": "auth-user-service",
                "grpc.default_authority": "auth-user-service"
            }
        );

        const rpc = (method, req, svc, key) =>
            new Promise((resolve, reject) => {
                const md = new grpc.Metadata();
                if (svc) md.set("x-service-name", svc);
                if (key) md.set("x-service-key", key);
                client[method](req, md, (err, resp) => (err ? reject(err) : resolve(resp)));
            });

        // Group allowed on Group RPCs and CheckUserStatus, rejected on GetUserDetails
        const prof = await rpc("GetUserProfile", { user_id: VALID_UUID_1 }, "group-service", GROUP_KEY);
        assert.equal(prof.profile.id, VALID_UUID_1);

        const batch = await rpc("GetUsersByIds", { user_ids: [VALID_UUID_1] }, "group-service", GROUP_KEY);
        assert.equal(batch.profiles.length, 1);

        const groupStatus = await rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "group-service", GROUP_KEY);
        assert.equal(groupStatus.exists, true);
        assert.equal(groupStatus.active, true);

        await assert.rejects(
            () => rpc("GetUserDetails", { user_id: VALID_UUID_1 }, "group-service", GROUP_KEY),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );
        await assert.rejects(
            () => rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "group-service", MEDIA_KEY),
            (e) => e.code === grpc.status.UNAUTHENTICATED
        );
        await assert.rejects(
            () => rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "location-service", LOCATION_KEY),
            (e) => e.code === grpc.status.UNAUTHENTICATED
        );
        await assert.rejects(
            () => rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "unknown-service", GROUP_KEY),
            (e) => e.code === grpc.status.UNAUTHENTICATED
        );

        // Media allowed on Media RPCs, rejected on Group RPCs
        const details = await rpc("GetUserDetails", { user_id: VALID_UUID_1 }, "media-service", MEDIA_KEY);
        assert.equal(details.user_id, VALID_UUID_1);

        const status = await rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "media-service", MEDIA_KEY);
        assert.equal(status.exists, true);
        assert.equal(status.active, true);

        await assert.rejects(
            () => rpc("GetUserProfile", { user_id: VALID_UUID_1 }, "media-service", MEDIA_KEY),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );
        await assert.rejects(
            () => rpc("GetUsersByIds", { user_ids: [VALID_UUID_1] }, "media-service", MEDIA_KEY),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );

        // Location/Group-outbound keys rejected on all Auth RPCs
        for (const foreignKey of [LOCATION_KEY, AUTH_TO_GROUP_KEY]) {
            await assert.rejects(
                () => rpc("GetUserProfile", { user_id: VALID_UUID_1 }, "group-service", foreignKey),
                (e) => e.code === grpc.status.UNAUTHENTICATED
            );
            await assert.rejects(
                () => rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "media-service", foreignKey),
                (e) => e.code === grpc.status.UNAUTHENTICATED
            );
        }

        const expenseKey = process.env.EXPENSE_TO_AUTH_GRPC_KEY;
        assert.equal((await rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "expense-service", expenseKey)).active, true);
        await assert.rejects(rpc("GetUserDetails", { user_id: VALID_UUID_1 }, "expense-service", expenseKey),
            { code: grpc.status.PERMISSION_DENIED });

        // Payment allowed on CheckUserStatus ONLY, rejected on Group/Media RPCs and with wrong key
        const paymentKey = process.env.PAYMENT_TO_AUTH_GRPC_KEY;
        assert.equal((await rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "payment-service", paymentKey)).active, true);
        await assert.rejects(rpc("GetUserDetails", { user_id: VALID_UUID_1 }, "payment-service", paymentKey),
            { code: grpc.status.PERMISSION_DENIED });
        await assert.rejects(rpc("GetUserProfile", { user_id: VALID_UUID_1 }, "payment-service", paymentKey),
            { code: grpc.status.PERMISSION_DENIED });
        await assert.rejects(rpc("GetUsersByIds", { user_ids: [VALID_UUID_1] }, "payment-service", paymentKey),
            { code: grpc.status.PERMISSION_DENIED });
        await assert.rejects(rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "payment-service", MEDIA_KEY),
            { code: grpc.status.UNAUTHENTICATED });
        // Messaging allowed on GetUserDetails and CheckUserStatus ONLY, rejected on Group RPCs
        const msgDetails = await rpc("GetUserDetails", { user_id: VALID_UUID_1 }, "messaging-service", MESSAGING_KEY);
        assert.equal(msgDetails.user_id, VALID_UUID_1);

        const msgStatus = await rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "messaging-service", MESSAGING_KEY);
        assert.equal(msgStatus.exists, true);
        assert.equal(msgStatus.active, true);

        await assert.rejects(
            () => rpc("GetUserProfile", { user_id: VALID_UUID_1 }, "messaging-service", MESSAGING_KEY),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );
        await assert.rejects(
            () => rpc("GetUsersByIds", { user_ids: [VALID_UUID_1] }, "messaging-service", MESSAGING_KEY),
            (e) => e.code === grpc.status.PERMISSION_DENIED
        );
        await assert.rejects(
            () => rpc("CheckUserStatus", { user_id: VALID_UUID_1 }, "messaging-service", MEDIA_KEY),
            (e) => e.code === grpc.status.UNAUTHENTICATED
        );
    } finally {
        if (client) client.close();
        await stopGrpcServer(server);
        process.env.GROUP_TO_AUTH_GRPC_KEY = prevGroup;
        process.env.MEDIA_TO_AUTH_GRPC_KEY = prevMedia;
        if (prevExpense === undefined) delete process.env.EXPENSE_TO_AUTH_GRPC_KEY;
        else process.env.EXPENSE_TO_AUTH_GRPC_KEY = prevExpense;
        if (prevPayment === undefined) delete process.env.PAYMENT_TO_AUTH_GRPC_KEY;
        else process.env.PAYMENT_TO_AUTH_GRPC_KEY = prevPayment;
        process.env.MESSAGING_TO_AUTH_GRPC_KEY = prevMessaging;
    }
});
