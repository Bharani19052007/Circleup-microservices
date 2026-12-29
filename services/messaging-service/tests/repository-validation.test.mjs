import test from "node:test";
import assert from "node:assert/strict";
import { withTransaction } from "../src/config/db.js";
import { buildDirectPairKey, AppError } from "../src/utils/errors.js";
import { createOrGetDirectConversation } from "../src/repositories/conversation.repository.js";
import { sendMessage, listMessages, editMessage } from "../src/repositories/message.repository.js";
import { markDelivered, markRead } from "../src/repositories/receipt.repository.js";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const C1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("buildDirectPairKey produces canonical order and rejects self-DM", () => {
    assert.equal(buildDirectPairKey(U2, U1), `${U1}:${U2}`);
    assert.equal(buildDirectPairKey(U1.toUpperCase(), U2), `${U1}:${U2}`);
    assert.throws(
        () => buildDirectPairKey(U1, U1),
        (err) => err instanceof AppError && err.code === "INVALID_DIRECT_RECIPIENT"
    );
});

test("withTransaction commits on resolve and issues ROLLBACK on thrown error", async () => {
    const queries = [];
    let released = false;
    const fakePool = {
        connect: async () => ({
            query: async (sql) => {
                queries.push(sql);
                return { rows: [], rowCount: 0 };
            },
            release: () => {
                released = true;
            }
        })
    };

    const ok = await withTransaction(async (client) => {
        await client.query("SELECT 1");
        return "committed";
    }, fakePool);
    assert.equal(ok, "committed");
    assert.deepEqual(queries, ["BEGIN", "SELECT 1", "COMMIT"]);
    assert.equal(released, true);

    queries.length = 0;
    released = false;
    await assert.rejects(
        () => withTransaction(async (client) => {
            await client.query("INSERT INTO bad VALUES (1)");
            throw new Error("boom");
        }, fakePool),
        /boom/
    );
    assert.deepEqual(queries, ["BEGIN", "INSERT INTO bad VALUES (1)", "ROLLBACK"]);
    assert.equal(released, true);
});

test("Repositories validate UUIDs, content bounds, cursors, and receipt sequence inputs before touching DB", async () => {
    const untouchedPool = {
        connect: async () => {
            throw new Error("DB should not be called on invalid input");
        },
        query: async () => {
            throw new Error("DB should not be called on invalid input");
        }
    };

    await assert.rejects(
        () => createOrGetDirectConversation({ userAId: "bad", userBId: U2 }, untouchedPool),
        (err) => err.statusCode === 400
    );

    await assert.rejects(
        () => sendMessage({
            conversationId: C1,
            senderId: U1,
            clientMsgId: M1,
            type: "text",
            body: ""
        }, untouchedPool),
        (err) => err.code === "EMPTY_MESSAGE"
    );

    await assert.rejects(
        () => sendMessage({
            conversationId: C1,
            senderId: U1,
            clientMsgId: M1,
            type: "text",
            body: "a".repeat(4001)
        }, untouchedPool),
        (err) => err.code === "INVALID_MESSAGE_BODY"
    );

    await assert.rejects(
        () => listMessages({ conversationId: C1, userId: U1, beforeSeq: 5, afterSeq: 1 }, untouchedPool),
        (err) => err.code === "INVALID_CURSOR"
    );

    await assert.rejects(
        () => editMessage({ messageId: M1, senderId: U1, body: "   " }, untouchedPool),
        (err) => err.code === "INVALID_MESSAGE_BODY"
    );

    await assert.rejects(
        () => markDelivered({ conversationId: C1, userId: U1, upToSeq: -1 }, untouchedPool),
        (err) => err.code === "INVALID_SEQUENCE"
    );

    await assert.rejects(
        () => markRead({ conversationId: C1, userId: U1, upToSeq: "abc" }, untouchedPool),
        (err) => err.code === "INVALID_SEQUENCE"
    );
});
