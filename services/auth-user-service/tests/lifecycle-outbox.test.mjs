import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import grpc from "@grpc/grpc-js";

process.env.SUPABASE_URL ||= "http://127.0.0.1:1";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= randomBytes(32).toString("hex");
process.env.SUPABASE_PUBLISHABLE_KEY ||= randomBytes(32).toString("hex");

const { withGroupMediaOrMessagingServiceAuth } = await import("../src/grpc/grpc.auth.js");
const {
    createLifecycleOutboxDispatcher,
    createLocationLifecycleSender,
    buildDefaultDestinations
} = await import("../src/services/lifecycleOutbox.js");
const { notifyAccountLifecycle } = await import("../src/grpc/client/group.client.js");
const { notifyMessagingAccountLifecycle, closeMessagingClient } = await import("../src/grpc/client/messaging.client.js");

test("CheckUserStatus auth middleware allows group-service, media-service, messaging-service and rejects others", async () => {
    const keys = {
        GROUP_TO_AUTH_GRPC_KEY: randomBytes(32).toString("hex"),
        MEDIA_TO_AUTH_GRPC_KEY: randomBytes(32).toString("hex"),
        MESSAGING_TO_AUTH_GRPC_KEY: randomBytes(32).toString("hex")
    };
    const saved = {};
    for (const [k, v] of Object.entries(keys)) {
        saved[k] = process.env[k];
        process.env[k] = v;
    }

    try {
        const wrapped = withGroupMediaOrMessagingServiceAuth((call, cb) => cb(null, { exists: true, active: true }));
        const invoke = (serviceName, key) => new Promise((resolve) => {
            const metadata = new grpc.Metadata();
            if (serviceName) metadata.set("x-service-name", serviceName);
            if (key) metadata.set("x-service-key", key);
            wrapped({ metadata, getPath: () => "/circleup.auth.v1.AuthService/CheckUserStatus" }, (err, res) => {
                resolve({ err, res });
            });
        });

        for (const [svc, envName] of [
            ["group-service", "GROUP_TO_AUTH_GRPC_KEY"],
            ["media-service", "MEDIA_TO_AUTH_GRPC_KEY"],
            ["messaging-service", "MESSAGING_TO_AUTH_GRPC_KEY"]
        ]) {
            const ok = await invoke(svc, keys[envName]);
            assert.equal(ok.err, null);
            assert.deepEqual(ok.res, { exists: true, active: true });
        }

        const wrongKey = await invoke("group-service", randomBytes(32).toString("hex"));
        assert.equal(wrongKey.err?.code, grpc.status.UNAUTHENTICATED);

        const reusedKey = await invoke("group-service", keys.MEDIA_TO_AUTH_GRPC_KEY);
        assert.equal(reusedKey.err?.code, grpc.status.UNAUTHENTICATED);

        const unknownSvc = await invoke("location-service", keys.GROUP_TO_AUTH_GRPC_KEY);
        assert.equal(unknownSvc.err?.code, grpc.status.UNAUTHENTICATED);
    } finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
});

test("notifyAccountLifecycle validates inputs strictly before network call", async () => {
    await assert.rejects(
        () => notifyAccountLifecycle({ event_id: "bad", user_id: randomUUID(), status: "SUSPENDED", account_version: 1, occurred_at: new Date().toISOString() }),
        { code: "INVALID_EVENT_ID" }
    );
    await assert.rejects(
        () => notifyAccountLifecycle({ event_id: randomUUID(), user_id: randomUUID(), status: "UNSPECIFIED", account_version: 1, occurred_at: new Date().toISOString() }),
        { code: "INVALID_LIFECYCLE_STATUS" }
    );
    await assert.rejects(
        () => notifyAccountLifecycle({ event_id: randomUUID(), user_id: randomUUID(), status: "DELETED", account_version: 0, occurred_at: new Date().toISOString() }),
        { code: "INVALID_ACCOUNT_VERSION" }
    );
});

test("createLifecycleOutboxDispatcher delivers accepted events and keeps failures pending with backoff", async () => {
    const ev1 = {
        event_id: randomUUID(),
        user_id: randomUUID(),
        account_version: 1,
        status: "SUSPENDED",
        occurred_at: new Date().toISOString(),
        attempts: 1
    };
    const ev2 = {
        event_id: randomUUID(),
        user_id: randomUUID(),
        account_version: 2,
        status: "DELETED",
        occurred_at: new Date().toISOString(),
        attempts: 2
    };

    const delivered = [];
    const failed = [];
    let attempt = 0;

    const dispatcher = createLifecycleOutboxDispatcher({
        outboxStore: {
            claim: async () => [ev1, ev2],
            markDelivered: async (id) => { delivered.push(id); },
            markFailed: async (id, code, backoff) => { failed.push({ id, code, backoff }); }
        },
        sendLifecycleEvent: async (payload) => {
            attempt += 1;
            if (payload.event_id === ev2.event_id && attempt === 2) {
                throw Object.assign(new Error("Group down"), { code: "GROUP_UNAVAILABLE" });
            }
            return { accepted: true, duplicate: false, stale: false };
        },
        baseBackoffSeconds: 2,
        maxBackoffSeconds: 60
    });

    const firstRun = await dispatcher.drainOnce();
    assert.deepEqual(firstRun, { claimed: 2, delivered: 1, deferred: 1 });
    assert.deepEqual(delivered, [ev1.event_id]);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].id, ev2.event_id);
    assert.equal(failed[0].code, "GROUP_UNAVAILABLE");
    assert.equal(failed[0].backoff, 4);

    // Retry succeeds cleanly (ev2 delivered on retry)
    const secondRun = await dispatcher.drainOnce();
    assert.equal(secondRun.delivered, 2);
});

test("Per-destination outbox isolates Group success from Messaging failure and Location skips ACTIVE restore", async () => {
    const ev = {
        event_id: randomUUID(),
        user_id: randomUUID(),
        account_version: 1,
        status: "SUSPENDED",
        occurred_at: new Date().toISOString()
    };
    const restoreEv = {
        event_id: randomUUID(),
        user_id: ev.user_id,
        account_version: 2,
        status: "ACTIVE",
        occurred_at: new Date().toISOString()
    };
    const rows = new Map([
        [`${ev.event_id}:group`, { ...ev, destination: "group", delivery_status: "PENDING", attempts: 0 }],
        [`${ev.event_id}:messaging`, { ...ev, destination: "messaging", delivery_status: "PENDING", attempts: 0 }],
        [`${restoreEv.event_id}:location`, { ...restoreEv, destination: "location", delivery_status: "PENDING", attempts: 0 }]
    ]);
    let msgOnline = false;
    let locationCalls = 0;

    const store = {
        async claimForDestination(dest) {
            return [...rows.values()]
                .filter((r) => r.destination === dest && r.delivery_status === "PENDING")
                .map((r) => { r.attempts += 1; return { ...r }; });
        },
        async markSucceeded(id, dest) {
            rows.get(`${id}:${dest}`).delivery_status = "DELIVERED";
        },
        async markFailed(id, dest, code, backoff, terminal) {
            const r = rows.get(`${id}:${dest}`);
            r.last_error_code = code;
            if (terminal) r.delivery_status = "FAILED";
        }
    };

    const dispatcher = createLifecycleOutboxDispatcher({
        outboxStore: store,
        destinations: [
            { name: "group", send: async () => ({ accepted: true }) },
            {
                name: "messaging",
                send: async () => {
                    if (!msgOnline) throw Object.assign(new Error("down"), { code: "MESSAGING_UNAVAILABLE" });
                    return { accepted: true };
                }
            },
            {
                name: "location",
                send: createLocationLifecycleSender(async () => {
                    locationCalls += 1;
                    return { success: true };
                })
            }
        ]
    });

    const run1 = await dispatcher.drainOnce();
    assert.deepEqual(run1.byDestination.group, { claimed: 1, delivered: 1, deferred: 0 });
    assert.deepEqual(run1.byDestination.messaging, { claimed: 1, delivered: 0, deferred: 1 });
    assert.deepEqual(run1.byDestination.location, { claimed: 1, delivered: 1, deferred: 0 });
    assert.equal(locationCalls, 0, "ACTIVE restoration must never restart or call Location stop");
    assert.equal(rows.get(`${ev.event_id}:group`).delivery_status, "DELIVERED");
    assert.equal(rows.get(`${ev.event_id}:messaging`).delivery_status, "PENDING");
    assert.equal(rows.get(`${ev.event_id}:messaging`).last_error_code, "MESSAGING_UNAVAILABLE");

    // Second run retries ONLY messaging without re-sending group
    msgOnline = true;
    const run2 = await dispatcher.drainOnce();
    assert.deepEqual(run2.byDestination.group, { claimed: 0, delivered: 0, deferred: 0 });
    assert.deepEqual(run2.byDestination.messaging, { claimed: 1, delivered: 1, deferred: 0 });
    assert.equal(rows.get(`${ev.event_id}:messaging`).delivery_status, "DELIVERED");

    // Default destinations keep messaging & location disabled unless opted in
    const defaults = buildDefaultDestinations({});
    assert.deepEqual(defaults.map((d) => d.name), ["group"]);
});

test("notifyMessagingAccountLifecycle validates inputs strictly and rejects invalid configs", async () => {
    await assert.rejects(
        () => notifyMessagingAccountLifecycle({ event_id: "bad", user_id: randomUUID(), status: "SUSPENDED", account_version: 1, occurred_at: new Date().toISOString() }),
        { code: "INVALID_EVENT_ID" }
    );
    await assert.rejects(
        () => notifyMessagingAccountLifecycle({ event_id: randomUUID(), user_id: "bad", status: "SUSPENDED", account_version: 1, occurred_at: new Date().toISOString() }),
        { code: "INVALID_USER_ID" }
    );
    await assert.rejects(
        () => notifyMessagingAccountLifecycle({ event_id: randomUUID(), user_id: randomUUID(), status: "BOGUS", account_version: 1, occurred_at: new Date().toISOString() }),
        { code: "INVALID_LIFECYCLE_STATUS" }
    );
    await assert.rejects(
        () => notifyMessagingAccountLifecycle({ event_id: randomUUID(), user_id: randomUUID(), status: "ACTIVE", account_version: 0, occurred_at: new Date().toISOString() }),
        { code: "INVALID_ACCOUNT_VERSION" }
    );

    const saved = {
        NODE_ENV: process.env.NODE_ENV,
        MESSAGING_SERVICE_TLS_SERVER_NAME: process.env.MESSAGING_SERVICE_TLS_SERVER_NAME
    };
    try {
        process.env.NODE_ENV = "production";
        process.env.MESSAGING_SERVICE_TLS_SERVER_NAME = "localhost";
        await assert.rejects(
            () => notifyMessagingAccountLifecycle({
                event_id: randomUUID(), user_id: randomUUID(), status: "SUSPENDED",
                account_version: 1, occurred_at: new Date().toISOString()
            }),
            { code: "MESSAGING_CONFIG_ERROR" }
        );
    } finally {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        closeMessagingClient();
    }
});

test("Expense delivery is opt-in and uses its own sender", () => {
    assert.ok(!buildDefaultDestinations({}).some(d => d.name === "expense"));
    const expense = async () => ({ accepted: true });
    const enabled = buildDefaultDestinations({ AUTH_LIFECYCLE_EXPENSE_ENABLED: "true" }, { expense });
    assert.equal(enabled.find(d => d.name === "expense").send, expense);
});
