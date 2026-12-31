import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import crypto from "node:crypto";

import {
    attachPoolErrorHandler,
    checkDbReadiness,
    classifyDbError,
    isDbUnavailableError,
    withTransaction,
    createDbPool,
    closeDbPool
} from "../src/config/db.js";
import { createApp } from "../src/app.js";
import { errorHandler } from "../src/middleware/error.middleware.js";
import { sendMessage } from "../src/repositories/message.repository.js";

test("Idle-client error handler logs sanitized metadata without crashing or leaking secrets", () => {
    const fakePool = new EventEmitter();
    const logs = [];
    const state = attachPoolErrorHandler(fakePool, (entry) => logs.push(entry));

    const err = new Error("Connection terminated unexpectedly postgresql://postgres:TOP_SECRET_PW@host:5432/postgres");
    err.code = "57P01";
    fakePool.emit("error", err);

    assert.equal(state.idleErrorCount, 1);
    assert.ok(state.lastErrorAt);
    assert.equal(state.lastErrorCategory, "57P01");
    assert.equal(logs.length, 1);
    const serialized = JSON.stringify(logs[0]);
    assert.ok(!serialized.includes("TOP_SECRET_PW"));
    assert.ok(!serialized.includes("postgresql://"));
    assert.equal(logs[0].event, "idle_client_error");
    assert.equal(logs[0].code, "57P01");

    // createDbPool automatically attaches a listener with rejectUnauthorized intact
    const realPool = createDbPool({
        connectionString: "postgresql://user:pass@127.0.0.1:1/postgres",
        ssl: true,
        logger: (entry) => logs.push(entry)
    });
    assert.equal(realPool.listenerCount("error"), 1);
    assert.deepEqual(realPool.options.ssl, { rejectUnauthorized: true });
    assert.equal(realPool.options.keepAlive, true);
    assert.equal(realPool.options.query_timeout, 15_000);
    assert.equal(realPool.options.connectionTimeoutMillis, 5_000);
    realPool.emit("error", new Error("Connection terminated unexpectedly"));
    assert.equal(logs.length, 2);
    assert.equal(logs[1].category, "connection_terminated");
    return realPool.end();
});

test("Readiness probe returns 503 during DB outage and recovers to 200 without affecting /health liveness", async () => {
    let healthy = false;
    const fakePool = {
        async query() {
            if (!healthy) {
                const err = new Error("Connection terminated unexpectedly");
                err.code = "ECONNRESET";
                throw err;
            }
            return { rows: [{ ready: 1 }] };
        }
    };

    const app = createApp({
        checkDbReadiness: () => checkDbReadiness(fakePool, 1000)
    });

    const server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const { port } = server.address();

    try {
        const healthDown = await fetch(`http://127.0.0.1:${port}/health`);
        assert.equal(healthDown.status, 200);

        const readyDown = await fetch(`http://127.0.0.1:${port}/ready`);
        assert.equal(readyDown.status, 503);
        const readyDownBody = await readyDown.json();
        assert.equal(readyDownBody.status, "NOT_READY");
        assert.equal(readyDownBody.database, "DOWN");

        // Database recovers without restarting app
        healthy = true;
        const readyUp = await fetch(`http://127.0.0.1:${port}/ready`);
        assert.equal(readyUp.status, 200);
        const readyUpBody = await readyUp.json();
        assert.equal(readyUpBody.status, "READY");
        assert.equal(readyUpBody.database, "UP");

        // Readiness probe times out safely on stalled query
        const slowPool = { query: () => new Promise(() => {}) };
        const timedOut = await checkDbReadiness(slowPool, 250);
        assert.equal(timedOut.ok, false);
        assert.equal(timedOut.code, "ETIMEDOUT");
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test("errorHandler returns sanitized 503 for transient DB outages and preserves 500 for non-connection errors", () => {
    const makeRes = () => {
        const res = { statusCode: 200, body: null, headersSent: false };
        res.status = (c) => { res.statusCode = c; return res; };
        res.json = (b) => { res.body = b; return res; };
        return res;
    };

    const connErr = new Error("Connection terminated unexpectedly secret=123");
    assert.equal(isDbUnavailableError(connErr), true);
    assert.equal(classifyDbError(connErr), "connection_terminated");
    const r1 = makeRes();
    errorHandler(connErr, {}, r1, () => {});
    assert.equal(r1.statusCode, 503);
    assert.equal(r1.body.code, "DATABASE_UNAVAILABLE");
    assert.ok(!JSON.stringify(r1.body).includes("secret=123"));

    const sqlErr = new Error("duplicate key value violates unique constraint");
    sqlErr.code = "23505";
    assert.equal(isDbUnavailableError(sqlErr), false);
    const r2 = makeRes();
    errorHandler(sqlErr, {}, r2, () => {});
    assert.equal(r2.statusCode, 500);
    assert.equal(r2.body.message, "Internal server error");
});

test("withTransaction propagates query errors, discards broken sockets, and never swallows or auto-retries writes", async () => {
    const released = [];
    const statements = [];
    const clientNormalFail = {
        async query(sql) {
            statements.push(sql);
            if (sql === "INSERT") {
                const err = new Error("constraint violation");
                err.code = "23514";
                throw err;
            }
            return { rows: [] };
        },
        release(err) {
            released.push({ mode: "normal", destroyed: Boolean(err) });
        }
    };

    await assert.rejects(
        () => withTransaction((c) => c.query("INSERT"), { connect: async () => clientNormalFail }),
        (err) => err.code === "23514"
    );
    assert.deepEqual(statements, ["BEGIN", "INSERT", "ROLLBACK"]);
    assert.deepEqual(released, [{ mode: "normal", destroyed: false }]);

    // Broken socket during transaction destroys connection on release
    let connectAttempts = 0;
    const clientDropped = {
        async query(sql) {
            if (sql === "INSERT") throw new Error("Connection terminated unexpectedly");
            if (sql === "ROLLBACK") throw new Error("Connection terminated unexpectedly");
            return { rows: [] };
        },
        release(err) {
            released.push({ mode: "dropped", destroyed: Boolean(err) });
        }
    };

    await assert.rejects(
        () => withTransaction((c) => c.query("INSERT"), {
            connect: async () => {
                connectAttempts += 1;
                return clientDropped;
            }
        }),
        /Connection terminated unexpectedly/
    );
    assert.equal(connectAttempts, 1); // No automatic retry of write transaction
    assert.deepEqual(released[1], { mode: "dropped", destroyed: true });
});

test("sendMessage preserves idempotency flag and does not auto-retry failed writes", async () => {
    const convId = crypto.randomUUID();
    const senderId = crypto.randomUUID();
    const clientMsgId = crypto.randomUUID();
    const msgId = crypto.randomUUID();

    let callCount = 0;
    const mockClient = {
        release() {},
        async query(sql) {
            if (!sql.includes("send_message_tx")) return { rows: [] };
            callCount += 1;
            if (callCount === 1) {
                throw new Error("Connection terminated unexpectedly");
            }
            return {
                rows: [{
                    message_id: msgId,
                    conversation_id: convId,
                    seq: "7",
                    sender_id: senderId,
                    client_msg_id: clientMsgId,
                    type: "text",
                    body: "hello",
                    media_id: null,
                    media_metadata: null,
                    location_payload: null,
                    reply_to_message_id: null,
                    edited_at: null,
                    deleted_at: null,
                    created_at: new Date().toISOString(),
                    was_duplicate: callCount === 3
                }]
            };
        }
    };

    // First write failure propagates immediately with no hidden retry
    await assert.rejects(
        () => sendMessage({ conversationId: convId, senderId, clientMsgId, body: "hello" }, mockClient),
        /Connection terminated unexpectedly/
    );
    assert.equal(callCount, 1);

    // Explicit caller retries return original row and duplicate=true on replay
    const firstOk = await sendMessage({ conversationId: convId, senderId, clientMsgId, body: "hello" }, mockClient);
    const replay = await sendMessage({ conversationId: convId, senderId, clientMsgId, body: "hello" }, mockClient);
    assert.equal(firstOk.duplicate, false);
    assert.equal(replay.duplicate, true);
    assert.equal(firstOk.message.id, replay.message.id);
    assert.equal(replay.message.seq, 7);
});

test("closeDbPool handles repeated and concurrent calls gracefully", async () => {
    await Promise.all([closeDbPool(), closeDbPool()]);
    await closeDbPool();
});
