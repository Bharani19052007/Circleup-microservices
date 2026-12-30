import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import grpc from "@grpc/grpc-js";
import loader from "@grpc/proto-loader";

process.env.DOTENV_CONFIG_PATH ||= devNull;

const group = randomUUID(), user = randomUUID(), token = randomUUID();
const key = () => randomBytes(32).toString("hex");
const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = path => readFileSync(join(root, path), "utf8").replaceAll("\r\n", "\n").trim();

test("Peer schemas match canonical files present on origin/develop", () => {
    for (const [name, service] of [["auth", "auth-user"], ["media", "media"], ["group", "location"]]) {
        assert.equal(
            read("proto/" + name + ".proto"),
            read("services/" + service + "-service/src/proto/" + name + ".proto")
        );
    }
});

test("Group gRPC over loopback TLS, simulated Auth, Media and Supabase", async t => {
    const dir = mkdtempSync(join(tmpdir(), "circleup-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const cert = join(dir, "cert.pem"), secret = join(dir, "key.pem");
    execFileSync(process.env.OPENSSL_EXE || "openssl", [
        "req", "-x509", "-newkey", "rsa:2048",
        "-nodes", "-days", "1", "-subj", "/CN=localhost",
        "-addext", "subjectAltName=DNS:localhost",
        "-keyout", secret, "-out", cert
    ], { stdio: "pipe" });
    const credentials = grpc.ServerCredentials.createSsl(null, [{
        private_key: readFileSync(secret), cert_chain: readFileSync(cert)
    }], false);
    Object.assign(process.env, {
        SUPABASE_URL: "http://127.0.0.1:1", AUTH_SUPABASE_URL: "http://127.0.0.1:1",
        SUPABASE_SECRET_KEY: key(), AUTH_SUPABASE_PUBLISHABLE_KEY: key(), SUPABASE_SCHEMA: "group_service",
        EXPENSE_TO_GROUP_GRPC_KEY: key(), MEDIA_SERVICE_GRPC_KEY: key(), LOCATION_SERVICE_GRPC_KEY: key(),
        AUTH_TO_GROUP_GRPC_KEY: key(),
        GROUP_TO_AUTH_GRPC_KEY: key(), GROUP_TO_MEDIA_GRPC_KEY: key(), GROUP_TO_LOCATION_GRPC_KEY: key()
    });
    async function start(name, service, handlers) {
        const server = new grpc.Server();
        server.addService(service, handlers);
        t.after(() => server.forceShutdown());
        const port = await new Promise((resolve, reject) => server.bindAsync(
            "127.0.0.1:0",
            credentials,
            (err, value) => err ? reject(err) : resolve(value)
        ));
        process.env[name + "_GRPC_HOST"] = "localhost";
        process.env[name + "_GRPC_PORT"] = String(port);
        process.env[name + "_GRPC_CA_PATH"] = cert;
    }
    const { groupProto } = await import("../src/grpc/grpc.config.js");
    const { authenticateCall } = await import("../src/grpc/grpc.auth.js");
    const { createGroupHandlers } = await import("../src/grpc/group.grpc.controller.js");
    const db = (await import("../src/config/supabase.js")).default;
    const auth = (await import("../src/config/supabaseAuth.js")).default;
    auth.auth.getUser = async raw => raw === token ? { data: { user: { id: user } } } : { error: { status: 401 } };
    let member = true, configured = true;
    db.from = table => ({
        select() { return this; }, eq(column, value) { this[column] = value; return this; },
        async in(column, ids) {
            assert.equal(this.group_id, group);
            assert.equal(column, "user_id");
            return { data: ids.includes(user) ? [{ user_id: user, role: "MEMBER" }] : [] };
        },
        async maybeSingle() {
            const data = {
                groups: { id: group }, group_members: member ? { role: "MEMBER" } : null
            }[table];
            return { data };
        }
    });
    let limit = "1000";
    db.rpc = async (name, args) => {
        assert.deepEqual(args, { p_group_id: group, p_actor_id: user });
        if (name === "get_group_storage") {
            return { data: { group_id: group, limit_bytes: "1000", usage_available: true } };
        }
        assert.equal(name, "get_group_rules");
        return {
            data: member ? {
                group_id: group, limit_bytes: limit, max_image_bytes: configured ? "80" : null,
                features: configured ? { MEDIA_UPLOAD: true, MEDIA_VIEW: false } : {}
            } : null
        };
    };
    await start("GROUP", groupProto.GroupService.service, createGroupHandlers(authenticateCall));

    // Optional compatibility run from a reviewed, isolated Auth archive.
    if (process.env.GROUP_TEST_AUTH_CLIENT) {
        await t.test("Archived Auth client calls six protected Group methods", async t => {
            Object.assign(process.env, {
                GROUP_SERVICE_HOST: "localhost", GROUP_SERVICE_PORT: process.env.GROUP_GRPC_PORT,
                GROUP_SERVICE_CA_PATH: cert, GROUP_SERVICE_TLS_SERVER_NAME: ""
            });
            const client = await import(pathToFileURL(process.env.GROUP_TEST_AUTH_CLIENT).href);
            t.after(client.closeGroupClient);
            assert.equal((await client.checkGroupExists(group)).exists, true);
            assert.equal((await client.checkMembership(group, user, token)).is_member, true);
            assert.equal((await client.checkGroupPermission(group, user, "MEDIA_VIEW", token)).allowed, true);
            assert.equal((await client.getStorageLimit(group, user, token)).limit_bytes, "1000");
            assert.equal((await client.checkFeatureEnabled(group, user, "MEDIA_UPLOAD", token)).enabled, true);
            assert.equal((await client.getGroupRules(group, user, token)).max_image_bytes, "80");
        });
    }
    // Direct Media-identity caller built from Group proto (no dependency on uncommitted Media client edits).
    const mediaCaller = new groupProto.GroupService(
        "localhost:" + process.env.GROUP_GRPC_PORT,
        grpc.credentials.createSsl(readFileSync(cert))
    );
    t.after(() => mediaCaller.close());
    await t.test("TLS rejects wrong DNS name and untrusted CA", async () => {
        for (const [host, ca] of [["127.0.0.1", readFileSync(cert)], ["localhost", undefined]]) {
            const client = new groupProto.GroupService(host + ":" + process.env.GROUP_GRPC_PORT,
                grpc.credentials.createSsl(ca));
            try {
                await assert.rejects(new Promise((resolve, reject) =>
                    client.checkGroupExists({ group_id: group }, { deadline: Date.now() + 2000 },
                        (err, res) => err ? reject(err) : resolve(res))), { code: grpc.status.UNAVAILABLE });
            } finally { client.close(); }
        }
    });
    await t.test("Expired deadline fails closed", async () => {
        await assert.rejects(new Promise((resolve, reject) =>
            mediaCaller.checkGroupExists({ group_id: group }, { deadline: Date.now() - 1 },
                (err, res) => err ? reject(err) : resolve(res))), { code: grpc.status.DEADLINE_EXCEEDED });
    });
    await t.test("Auth batch overflow rejected before deduplication", async () => {
        const { getUsersByIds } = await import("../src/grpc/auth.client.js");
        await assert.rejects(
            getUsersByIds(Array(101).fill(user)),
            (err) => err?.statusCode === 400 && err?.code === "INVALID_BATCH_SIZE"
        );
    });
    await t.test("Cancellation stops work before authorization or dispatch", async () => {
        let count = 0;
        const handlers = createGroupHandlers(async call => {
            count++;
            call.cancelled = true;
            return { service: "media-service" };
        });
        for (const cancelled of [true, false]) {
            await handlers.CheckGroupExists({ cancelled, request: { group_id: group } }, () => assert.fail());
        }
        assert.equal(count, 1);
    });
    const mediaKey = process.env.MEDIA_SERVICE_GRPC_KEY;

    function callAsMedia(method, request, options = {}) {
        const metadata = new grpc.Metadata();
        metadata.set("x-service-name", options.serviceName ?? "media-service");
        const serviceKey = options.serviceKey === undefined ? mediaKey : options.serviceKey;
        if (serviceKey !== null) {
            metadata.set("x-service-key", serviceKey);
        }
        const jwt = options.jwt === undefined ? token : options.jwt;
        if (jwt !== null) {
            metadata.set("authorization", "Bearer " + jwt);
        }
        return new Promise((resolve, reject) => {
            mediaCaller[method](
                request,
                metadata,
                { deadline: Date.now() + 3000 },
                (error, response) => error ? reject(error) : resolve(response)
            );
        });
    }

    await t.test("Expense batch binds actor, group and participant set", async () => {
        const options = { serviceName: "expense-service", serviceKey: process.env.EXPENSE_TO_GROUP_GRPC_KEY };
        const req = { group_id: group, user_id: user, member_ids: [user, randomUUID()] };
        const batch = (overrides = {}) => callAsMedia("checkGroupMemberships", { ...req, ...overrides }, options);
        assert.deepEqual((await batch()).results.map(r => !!r.is_member), [true, false]);
        await assert.rejects(callAsMedia("checkGroupMemberships", req), { code: grpc.status.PERMISSION_DENIED });
        await assert.rejects(batch({ user_id: randomUUID() }), { code: grpc.status.PERMISSION_DENIED });
        for (const member_ids of [[], ["bad"], Array(101).fill(user)]) {
            await assert.rejects(batch({ member_ids }), { code: grpc.status.INVALID_ARGUMENT });
        }
        member = false;
        try { await assert.rejects(batch(), { code: grpc.status.PERMISSION_DENIED }); }
        finally { member = true; }
    });

    await t.test("Media identity calls all six Group RPCs", async () => {
        assert.equal((await callAsMedia("checkGroupExists", { group_id: group }, { jwt: null })).exists, true);
        assert.equal((await callAsMedia("checkMembership", { group_id: group, user_id: user })).is_member, true);
        assert.equal((await callAsMedia("checkGroupPermission", { group_id: group, user_id: user, permission: "MEDIA_VIEW" })).allowed, true);
        assert.equal((await callAsMedia("getStorageLimit", { group_id: group, user_id: user })).limit_bytes, "1000");
        assert.equal((await callAsMedia("checkFeatureEnabled", { group_id: group, user_id: user, feature: "media_upload" })).enabled, true);
        const rules = await callAsMedia("getGroupRules", { group_id: group, user_id: user });
        assert.equal(rules.features.MEDIA_UPLOAD, true);
        assert.equal(rules.max_image_bytes, "80");
        assert.equal(rules.limit_bytes, "1000");
    });

    // ==========================================
    // AUTH TO GROUP INTEGRATION TESTS
    // ==========================================

    const authCaller = new groupProto.GroupService(
        "localhost:" + process.env.GROUP_GRPC_PORT,
        grpc.credentials.createSsl(readFileSync(cert))
    );

    t.after(() => authCaller.close());

    const authKey = process.env.AUTH_TO_GROUP_GRPC_KEY;

    function callAsAuth(method, request, options = {}) {

        const metadata = new grpc.Metadata();

        const serviceName =
            options.serviceName ?? "auth-user-service";

        const serviceKey =
            options.serviceKey === undefined
                ? authKey
                : options.serviceKey;

        const jwt =
            options.jwt === undefined
                ? token
                : options.jwt;

        metadata.set("x-service-name", serviceName);

        if (serviceKey !== null) {
            metadata.set("x-service-key", serviceKey);
        }

        if (jwt !== null) {
            metadata.set("authorization", "Bearer " + jwt);
        }

        return new Promise((resolve, reject) => {
            authCaller[method](
                request,
                metadata,
                { deadline: Date.now() + 3000 },
                (error, response) =>
                    error ? reject(error) : resolve(response)
            );
        });
    }

    const authRequest = {
        group_id: group,
        user_id: user
    };

    await t.test("Auth calls all six Group RPCs", async () => {

        const exists = await callAsAuth(
            "checkGroupExists",
            { group_id: group },
            { jwt: null }
        );

        assert.equal(exists.exists, true);

        const membership = await callAsAuth(
            "checkMembership",
            authRequest
        );

        assert.equal(membership.is_member, true);
        assert.equal(membership.role, "MEMBER");

        const permission = await callAsAuth(
            "checkGroupPermission",
            {
                ...authRequest,
                permission: "MEDIA_VIEW"
            }
        );

        assert.equal(permission.allowed, true);

        const storage = await callAsAuth(
            "getStorageLimit",
            authRequest
        );

        assert.equal(String(storage.limit_bytes), "1000");

        const feature = await callAsAuth(
            "checkFeatureEnabled",
            {
                ...authRequest,
                feature: "MEDIA_UPLOAD"
            }
        );

        assert.equal(feature.enabled, true);

        const rules = await callAsAuth(
            "getGroupRules",
            authRequest
        );

        assert.equal(rules.group_id, group);
        assert.equal(rules.features.MEDIA_UPLOAD, true);
        assert.equal(String(rules.max_image_bytes), "80");
        assert.equal(String(rules.limit_bytes), "1000");
    });

    await t.test("Auth rejects incorrect service key", async () => {
        await assert.rejects(
            callAsAuth("checkGroupExists", authRequest, {
                serviceKey: key()
            }),
            { code: grpc.status.UNAUTHENTICATED }
        );
    });

    await t.test("Auth rejects missing service key", async () => {
        await assert.rejects(
            callAsAuth("checkGroupExists", authRequest, {
                serviceKey: null
            }),
            { code: grpc.status.UNAUTHENTICATED }
        );
    });

    await t.test("Auth rejects malformed service key", async () => {
        await assert.rejects(
            callAsAuth("checkGroupExists", authRequest, {
                serviceKey: "invalid-key"
            }),
            { code: grpc.status.UNAUTHENTICATED }
        );
    });

    await t.test("Auth cannot reuse Media service key", async () => {
        await assert.rejects(
            callAsAuth("checkGroupExists", authRequest, {
                serviceKey: process.env.MEDIA_SERVICE_GRPC_KEY
            }),
            { code: grpc.status.UNAUTHENTICATED }
        );
    });

    await t.test("Auth cannot reuse Location service key", async () => {
        await assert.rejects(
            callAsAuth("checkGroupExists", authRequest, {
                serviceKey: process.env.LOCATION_SERVICE_GRPC_KEY
            }),
            { code: grpc.status.UNAUTHENTICATED }
        );
    });

    await t.test("Auth rejects unknown service identity", async () => {
        await assert.rejects(
            callAsAuth("checkGroupExists", authRequest, {
                serviceName: "unknown-service"
            }),
            { code: grpc.status.UNAUTHENTICATED }
        );
    });

    await t.test("Auth rejects missing JWT on protected RPCs", async () => {

        for (const method of [
            "checkMembership",
            "checkGroupPermission",
            "getStorageLimit",
            "checkFeatureEnabled",
            "getGroupRules"
        ]) {
            await assert.rejects(
                callAsAuth(method, {
                    ...authRequest,
                    permission: "MEDIA_VIEW",
                    feature: "MEDIA_UPLOAD"
                }, { jwt: null }),
                { code: grpc.status.UNAUTHENTICATED }
            );
        }
    });

    await t.test("Auth rejects invalid JWT", async () => {
        await assert.rejects(
            callAsAuth("checkMembership", authRequest, {
                jwt: "invalid-token"
            }),
            { code: grpc.status.UNAUTHENTICATED }
        );
    });

    await t.test("Auth rejects mismatched user identity", async () => {
        await assert.rejects(
            callAsAuth("checkMembership", {
                group_id: group,
                user_id: randomUUID()
            }),
            { code: grpc.status.PERMISSION_DENIED }
        );
    });

    await t.test("Auth rejects unauthorized RPC path", async () => {

        const metadata = new grpc.Metadata();

        metadata.set("x-service-name", "auth-user-service");
        metadata.set("x-service-key", authKey);

        await assert.rejects(
            authenticateCall({
                metadata,
                getPath: () =>
                    "/circleup.group.v1.GroupService/DeleteGroup"
            }, false),
            { code: grpc.status.PERMISSION_DENIED }
        );
    });

    await t.test("NotifyAccountLifecycle allows only auth-user-service without user JWT", async () => {
        const authMeta = new grpc.Metadata();
        authMeta.set("x-service-name", "auth-user-service");
        authMeta.set("x-service-key", authKey);
        const identity = await authenticateCall({
            metadata: authMeta,
            getPath: () => "/circleup.group.v1.GroupService/NotifyAccountLifecycle"
        }, false);
        assert.equal(identity.service, "auth-user-service");
        assert.equal(identity.userId, null);

        for (const [svc, envName] of [
            ["media-service", "MEDIA_SERVICE_GRPC_KEY"],
            ["location-service", "LOCATION_SERVICE_GRPC_KEY"]
        ]) {
            const otherMeta = new grpc.Metadata();
            otherMeta.set("x-service-name", svc);
            otherMeta.set("x-service-key", process.env[envName]);
            await assert.rejects(
                authenticateCall({
                    metadata: otherMeta,
                    getPath: () => "/circleup.group.v1.GroupService/NotifyAccountLifecycle"
                }, false),
                { code: grpc.status.PERMISSION_DENIED }
            );
        }
    });

    await t.test("Auth rejects duplicate configured service keys", async () => {

        const saved = process.env.AUTH_TO_GROUP_GRPC_KEY;
        const savedAlias = process.env.AUTH_SERVICE_GRPC_KEY;
        delete process.env.AUTH_SERVICE_GRPC_KEY;

        try {
            for (const name of [
                "MEDIA_SERVICE_GRPC_KEY",
                "LOCATION_SERVICE_GRPC_KEY",
                "GROUP_TO_AUTH_GRPC_KEY",
                "GROUP_TO_MEDIA_GRPC_KEY",
                "GROUP_TO_LOCATION_GRPC_KEY"
            ]) {
                process.env.AUTH_TO_GROUP_GRPC_KEY = process.env[name];

                await assert.rejects(
                    import("../src/grpc/grpc.auth.js?duplicate=" + randomUUID()),
                    new RegExp(`(AUTH_TO_GROUP_GRPC_KEY|${name}) must be a distinct`)
                );
            }
        } finally {
            process.env.AUTH_TO_GROUP_GRPC_KEY = saved;
            if (savedAlias !== undefined) process.env.AUTH_SERVICE_GRPC_KEY = savedAlias;
        }
    });

    await t.test("Outgoing client rejects reused Auth key", async () => {

        const { callPeer } = await import("../src/grpc/peer.client.js");

        const saved = process.env.GROUP_TO_AUTH_GRPC_KEY;

        try {
            process.env.GROUP_TO_AUTH_GRPC_KEY = authKey;

            await assert.rejects(
                callPeer("AUTH", "getUserProfile", {
                    user_id: user
                }),
                /Use distinct service keys/
            );
        } finally {
            process.env.GROUP_TO_AUTH_GRPC_KEY = saved;
        }
    });

    await t.test("Reject invalid identity, missing access, disabled features and wrong keys", async () => {
        await assert.rejects(callAsMedia("checkMembership", { group_id: group, user_id: user }, { jwt: null }), { code: 16 });
        await assert.rejects(callAsMedia("checkMembership", { group_id: group, user_id: user }, { jwt: "invalid" }), { code: 16 });
        await assert.rejects(callAsMedia("getGroupRules", { group_id: group, user_id: randomUUID() }), { code: 7 });
        assert.equal((await callAsMedia("checkGroupPermission", { group_id: group, user_id: user, permission: "MEDIA_DELETE" })).allowed, false);
        assert.equal((await callAsMedia("checkFeatureEnabled", { group_id: group, user_id: user, feature: "unknown" })).enabled, false);
        assert.equal((await callAsMedia("checkFeatureEnabled", { group_id: group, user_id: user, feature: "MEDIA_VIEW" })).enabled, false);
        await assert.rejects(callAsMedia("checkFeatureEnabled", { group_id: group, user_id: user, feature: "bad.key" }), { code: 3 });
        configured = false;
        limit = null;
        const empty = await callAsMedia("getGroupRules", { group_id: group, user_id: user });
        assert.equal(empty.max_image_bytes, undefined);
        assert.equal(empty.limit_bytes, undefined);
        assert.deepEqual(empty.features ?? {}, {});
        member = false;
        await assert.rejects(callAsMedia("getGroupRules", { group_id: group, user_id: user }), { code: 7 });
        await assert.rejects(callAsMedia("checkFeatureEnabled", { group_id: group, user_id: user, feature: "media_upload" }), { code: 7 });
        member = true;
        await assert.rejects(callAsMedia("checkGroupExists", { group_id: group }, { jwt: null, serviceKey: key() }), { code: 16 });
    });
    await t.test("Migration 013 preserves zero and large byte limits as strings", async () => {
        for (const value of ["0", "9007199254740993"]) {
            limit = value;
            assert.equal((await callAsMedia("getGroupRules", { group_id: group, user_id: user })).limit_bytes, value);
        }
    });
    await t.test("Location may only call CheckMembership", async locationTest => {
        // Use the same grpc-js instance for this client and its Metadata.
        const locationCaller = new groupProto.GroupService(
            "localhost:" + process.env.GROUP_GRPC_PORT,
            grpc.credentials.createSsl(readFileSync(cert))
        );
        locationTest.after(() => locationCaller.close());
        const meta = new grpc.Metadata();
        meta.set("x-service-name", "location-service");
        meta.set("x-service-key", process.env.LOCATION_SERVICE_GRPC_KEY);
        meta.set("authorization", "Bearer " + token);
        const call = method => new Promise((resolve, reject) => locationCaller[method](
            { group_id: group, user_id: user }, meta, { deadline: Date.now() + 3000 },
            (err, res) => err ? reject(err) : resolve(res)));
        assert.equal((await call("checkMembership")).is_member, true);
        await assert.rejects(call("getGroupRules"), { code: 7 });
    });
    const { closePeers } = await import("../src/grpc/peer.client.js");
    t.after(closePeers);
    await t.test("Group status projection uses Group credentials and default-deny flags", async () => {
        const def = loader.loadSync(join(root, "services/group-service/src/grpc/auth-status.proto"), { keepCase: true });
        const statusService = grpc.loadPackageDefinition(def).circleup.auth.v1.AuthService;
        let metadata;
        await start("AUTH", statusService.service, {
            CheckUserStatus(call, cb) {
                metadata = call.metadata;
                cb(null, call.request.user_id === user ? { exists: true, active: true } : {});
            }
        });
        const { checkUserStatus, closeAuthClient } = await import("../src/grpc/auth.client.js");
        t.after(closeAuthClient);
        assert.deepEqual(await checkUserStatus(user), { exists: true, active: true });
        assert.deepEqual(metadata.get("x-service-name"), ["group-service"]);
        assert.ok(metadata.get("x-service-key")[0] === process.env.GROUP_TO_AUTH_GRPC_KEY);
        assert.deepEqual(metadata.get("authorization"), []);
        assert.equal((await checkUserStatus(group)).active, undefined);
        closeAuthClient();
        closePeers();
    });
    const responses = {
        GetUserProfile: { profile: { id: user } },
        GetUsersByIds: { profiles: [{ id: user }] },
        CheckUserStatus: { exists: true, active: true },
        GetGroupStorageUsage: { group_id: group, total_bytes: "9007199254740993" },
        GetGroupMediaCount: { count: 2 },
        GetGroupMediaSummary: { group_id: group, media_count: 2, total_bytes: "44" },
        GetMemberStorageUsage: { group_id: group, user_id: user, total_bytes: "23" },
        GetGroupMedia: { media: [{ media_id: group, file_size: "65", uploaded_by: user }] },
        DeleteGroupMedia: { success: true, deleted_count: 1 },
        GetGroupProfileMedia: { media_id: group },
        UpdateGroupProfileMedia: { success: true },
        DeleteGroupProfileMedia: { success: true },
        GetGroupLiveLocations: { locations: [{ user_id: user, latitude: 1 }] },
        GetGroupPins: { pins: [{ id: group, label: "test" }] },
        StopMemberLocation: { success: true, stopped_count: 1 },
        DeleteGroupLocationData: { success: true, deleted_pins_count: 1 }
    };
    for (const name of ["AUTH", "MEDIA", "LOCATION"]) {
        const file = name.toLowerCase();
        const api = await import("../src/grpc/" + file + ".client.js");
        const def = loader.loadSync(join(root, "proto", file + ".proto"), { keepCase: true });
        const pkg = grpc.loadPackageDefinition(def);
        const service = (name === "AUTH" ? pkg.circleup.auth.v1.AuthService : name === "MEDIA" ? pkg.circleup.media.v1.MediaService : pkg.circleup.location.v1.LocationService).service;
        const handlers = {};
        const received = [];
        let outage = false;
        for (const method of Object.keys(service)) {
            handlers[method] = (call, cb) => {
                if (outage) return cb({ code: grpc.status.UNAVAILABLE, details: "private failure" });
                received.push([method, call.request, call.metadata]);
                cb(null, responses[method]);
            };
        }
        await start(name, service, handlers);
        if (name === "AUTH") {
            t.after(() => api.closeAuthClient?.());
        }
        if (name === "MEDIA") {
            t.after(() => api.closeMediaClient?.());
        }
        if (name === "LOCATION") {
            t.after(() => api.closeLocationClient?.());
        }
        for (const method of Object.keys(service)) {
            if (name === "AUTH" && method === "GetUserDetails") continue;
            if (name === "LOCATION" && method === "StopUserLocationSharing") continue;
            await t.test(name + " " + method, async () => {
                const fn = api[method[0].toLowerCase() + method.slice(1)];
                const args = name === "AUTH" ? (method === "GetUsersByIds" ? [[user]] : [user]) : [group, user, token];
                const response = await fn(...args);
                assert.ok(responses[method]);
                assert.partialDeepStrictEqual(response, responses[method]);
                const [called, request, meta] = received.shift();
                assert.equal(called, method);
                assert.deepEqual(meta.get("x-service-name"), ["group-service"]);
                assert.ok(meta.get("x-service-key")[0] === process.env["GROUP_TO_" + name + "_GRPC_KEY"]);
                if (name !== "AUTH") assert.equal(request.group_id, group);
                if (name === "LOCATION") {
                    if (method !== "DeleteGroupLocationData") assert.equal(request.user_id, user);
                    assert.deepEqual(meta.get("authorization"), method.startsWith("Get") ? ["Bearer " + token] : []);
                }
                if (method === "GetUsersByIds") assert.deepEqual(request.user_ids, [user]);
                if (["GetUserProfile", "GetMemberStorageUsage"].includes(method)) assert.equal(request.user_id, user);
                if (method === "UpdateGroupProfileMedia") assert.equal(request.media_id, user);
                outage = true;
                try {
                    await assert.rejects(
                        fn(...args),
                        (err) => err?.statusCode === 503 &&
                            err?.code === `${name}_UNAVAILABLE` &&
                            err?.details?.grpcCode === grpc.status.UNAVAILABLE &&
                            !err.message.includes("private failure") &&
                            !JSON.stringify(err.details ?? "").includes("private failure")
                    );
                } finally { outage = false; }
            });
        }
    }
});
