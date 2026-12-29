import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import pg from "pg";

import { createDbPool, withTransaction } from "../src/config/db.js";
import { migrateUp, migrateDown, getAppliedMigrations } from "../src/config/migrate.js";
import {
    createOrGetDirectConversation,
    createOrGetGroupConversation,
    upsertParticipant,
    deactivateParticipant,
    getConversationForParticipant,
    listUserConversations,
    updateUserConversationState
} from "../src/repositories/conversation.repository.js";
import {
    sendMessage,
    listMessages,
    editMessage,
    softDeleteMessage
} from "../src/repositories/message.repository.js";
import {
    markDelivered,
    markRead,
    getConversationReadWatermarks
} from "../src/repositories/receipt.repository.js";

const ADMIN_URL =
    process.env.MESSAGING_TEST_ADMIN_URL ||
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const TEST_DB_NAME = `circleup_msg_m1_${Date.now()}_${process.pid}`;

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const GROUP_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GROUP_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let adminPool = null;
let testPool = null;
let dbReachable = false;

function buildTestDbUrl() {
    const url = new URL(ADMIN_URL);
    url.pathname = `/${TEST_DB_NAME}`;
    return url.toString();
}

before(async () => {
    adminPool = new pg.Pool({
        connectionString: ADMIN_URL,
        connectionTimeoutMillis: 2500
    });

    try {
        await adminPool.query("SELECT 1");
        dbReachable = true;
    } catch {
        dbReachable = false;
        return;
    }

    await adminPool.query(`CREATE DATABASE "${TEST_DB_NAME}"`);
    testPool = createDbPool({ connectionString: buildTestDbUrl(), max: 12 });

    // Ensure Supabase-style roles exist if testing against plain PostgreSQL
    await testPool.query(`
        DO $$
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
        END $$;
    `);
});

after(async () => {
    if (testPool) {
        await testPool.end();
    }
    if (adminPool && dbReachable) {
        await adminPool.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [TEST_DB_NAME]
        ).catch(() => {});
        await adminPool.query(`DROP DATABASE IF EXISTS "${TEST_DB_NAME}"`).catch(() => {});
    }
    if (adminPool) {
        await adminPool.end();
    }
});

test("Migrations 001 & 002 apply cleanly, enforce messaging_service schema isolation & RLS, and reverse cleanly", async (t) => {
    if (!dbReachable) {
        return t.skip("PostgreSQL server unavailable in current environment");
    }

    const appliedFirst = await migrateUp(testPool);
    assert.deepEqual(appliedFirst, ["001_create_messaging_tables", "002_messaging_transactions"]);

    // Idempotent re-run applies nothing new
    const appliedSecond = await migrateUp(testPool);
    assert.deepEqual(appliedSecond, []);

    const versions = await getAppliedMigrations(testPool);
    assert.equal(versions.length, 2);

    // All 5 domain tables live strictly in messaging_service (never public)
    const tablesRes = await testPool.query(`
        SELECT table_schema, table_name
        FROM information_schema.tables
        WHERE table_schema IN ('public', 'messaging_service')
          AND table_name IN ('conversations', 'conversation_participants', 'messages', 'message_receipts', 'user_conversation_state')
        ORDER BY table_name
    `);
    assert.equal(tablesRes.rows.length, 5);
    for (const row of tablesRes.rows) {
        assert.equal(row.table_schema, "messaging_service");
    }

    // RLS enabled on all 5 tables
    const rlsRes = await testPool.query(`
        SELECT relname, relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'messaging_service'
          AND relname IN ('conversations', 'conversation_participants', 'messages', 'message_receipts', 'user_conversation_state')
    `);
    assert.equal(rlsRes.rows.length, 5);
    for (const row of rlsRes.rows) {
        assert.equal(row.relrowsecurity, true);
    }

    // Least privilege: anon & authenticated roles cannot query messaging_service
    for (const role of ["anon", "authenticated"]) {
        await assert.rejects(
            () => withTransaction(async (client) => {
                await client.query(`SET LOCAL ROLE ${role}`);
                await client.query("SELECT * FROM messaging_service.conversations");
            }, testPool),
            /permission denied/
        );
    }

    // Reversible DOWN step 1 (drops function 002 while keeping tables)
    const downOne = await migrateDown(testPool, 1);
    assert.deepEqual(downOne, ["002_messaging_transactions"]);
    const fnCheck = await testPool.query(
        "SELECT to_regprocedure('messaging_service.send_message_tx(uuid,uuid,uuid,character varying,text,uuid,jsonb,jsonb,uuid)') AS fn"
    );
    assert.equal(fnCheck.rows[0].fn, null);

    // Reversible DOWN step 2 (drops 001 tables & messaging_service schema)
    const downTwo = await migrateDown(testPool, 1);
    assert.deepEqual(downTwo, ["001_create_messaging_tables"]);
    const schemaCheck = await testPool.query(
        "SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'messaging_service'"
    );
    assert.equal(schemaCheck.rows.length, 0);

    // Re-apply cleanly for subsequent repository tests
    const reapplied = await migrateUp(testPool);
    assert.deepEqual(reapplied, ["001_create_messaging_tables", "002_messaging_transactions"]);
});

test("Direct & group conversations deduplicate cleanly, enforce participant rules, and paginate sidebar", async (t) => {
    if (!dbReachable) {
        return t.skip("PostgreSQL server unavailable in current environment");
    }

    // (A,B) and (B,A) resolve to identical direct conversation
    const dm1 = await createOrGetDirectConversation({ userAId: USER_A, userBId: USER_B }, testPool);
    assert.equal(dm1.created, true);
    const dm2 = await createOrGetDirectConversation({ userAId: USER_B, userBId: USER_A }, testPool);
    assert.equal(dm2.created, false);
    assert.equal(dm2.conversation.id, dm1.conversation.id);

    // Group conversations & participant sync
    const grp1 = await createOrGetGroupConversation(
        { groupId: GROUP_1, title: "Core Team", createdBy: USER_A, participantIds: [USER_B] },
        testPool
    );
    assert.equal(grp1.created, true);

    const grp2 = await createOrGetGroupConversation(
        { groupId: GROUP_2, title: "Weekend Trip", createdBy: USER_A, participantIds: [USER_B, USER_C] },
        testPool
    );
    assert.equal(grp2.created, true);

    // Non-participant cannot inspect conversation
    const denied = await getConversationForParticipant({ conversationId: dm1.conversation.id, userId: USER_C }, testPool);
    assert.equal(denied, null);

    // Pin & archive state updates + sidebar keyset listing
    await updateUserConversationState({ conversationId: grp1.conversation.id, userId: USER_A, pinned: true }, testPool);
    await updateUserConversationState({ conversationId: grp2.conversation.id, userId: USER_A, archived: true }, testPool);

    const page1 = await listUserConversations({ userId: USER_A, filter: "all", limit: 1 }, testPool);
    assert.equal(page1.conversations.length, 1);
    assert.equal(page1.conversations[0].id, grp1.conversation.id); // pinned comes first
    assert.equal(page1.hasMore, true);

    const page2 = await listUserConversations({
        userId: USER_A,
        filter: "all",
        cursorUpdatedAt: page1.nextCursor.updatedAt,
        cursorId: page1.nextCursor.id,
        limit: 10
    }, testPool);
    assert.equal(page2.conversations.length, 1);
    assert.equal(page2.conversations[0].id, dm1.conversation.id);

    const archived = await listUserConversations({ userId: USER_A, filter: "archived" }, testPool);
    assert.equal(archived.conversations.length, 1);
    assert.equal(archived.conversations[0].id, grp2.conversation.id);

    // Deactivating participant removes access
    await upsertParticipant({ conversationId: grp1.conversation.id, userId: USER_C, role: "member" }, testPool);
    assert.ok(await getConversationForParticipant({ conversationId: grp1.conversation.id, userId: USER_C }, testPool));
    await deactivateParticipant({ conversationId: grp1.conversation.id, userId: USER_C }, testPool);
    assert.equal(await getConversationForParticipant({ conversationId: grp1.conversation.id, userId: USER_C }, testPool), null);
});

test("Concurrent message sending preserves monotonic seq, idempotency, receipts, pagination, edit/delete, and rollback", async (t) => {
    if (!dbReachable) {
        return t.skip("PostgreSQL server unavailable in current environment");
    }

    const { conversation } = await createOrGetDirectConversation({ userAId: USER_A, userBId: USER_C }, testPool);
    const convId = conversation.id;

    // 1. Concurrent sends (10 parallel messages across pool connections)
    const batch = Array.from({ length: 10 }, (_, idx) => ({
        conversationId: convId,
        senderId: idx % 2 === 0 ? USER_A : USER_C,
        clientMsgId: crypto.randomUUID(),
        type: "text",
        body: `Concurrent message #${idx + 1}`
    }));

    const sentResults = await Promise.all(batch.map((payload) => sendMessage(payload, testPool)));
    const seqs = sentResults.map((r) => r.message.seq).sort((a, b) => a - b);
    assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const r of sentResults) {
        assert.equal(r.duplicate, false);
    }

    // 2. Duplicate retry (both sequential & concurrent) returns original seq with duplicate=true and zero unread bump
    const dupPayload = {
        conversationId: convId,
        senderId: USER_A,
        clientMsgId: crypto.randomUUID(),
        type: "text",
        body: "Idempotent test message"
    };
    const firstSend = await sendMessage(dupPayload, testPool);
    assert.equal(firstSend.message.seq, 11);
    assert.equal(firstSend.duplicate, false);

    const [retry1, retry2] = await Promise.all([
        sendMessage(dupPayload, testPool),
        sendMessage(dupPayload, testPool)
    ]);
    assert.equal(retry1.duplicate, true);
    assert.equal(retry2.duplicate, true);
    assert.equal(retry1.message.id, firstSend.message.id);
    assert.equal(retry1.message.seq, 11);

    // 3. Transaction rollback test leaves database clean
    await assert.rejects(
        () => withTransaction(async (client) => {
            await sendMessage({
                conversationId: convId,
                senderId: USER_A,
                clientMsgId: crypto.randomUUID(),
                type: "text",
                body: "Should roll back"
            }, client);
            throw new Error("Simulated mid-transaction failure");
        }, testPool),
        /Simulated mid-transaction failure/
    );

    const convView = await getConversationForParticipant({ conversationId: convId, userId: USER_C }, testPool);
    assert.equal(Number(convView.last_message_seq), 11);

    // 4. Cursor pagination: beforeSeq history & afterSeq reconnect sync
    const recentPage = await listMessages({ conversationId: convId, userId: USER_C, limit: 4 }, testPool);
    assert.deepEqual(recentPage.messages.map((m) => m.seq), [8, 9, 10, 11]);
    assert.equal(recentPage.hasMore, true);
    assert.equal(recentPage.nextCursorSeq, 8);

    const olderPage = await listMessages({
        conversationId: convId,
        userId: USER_C,
        beforeSeq: recentPage.nextCursorSeq,
        limit: 4
    }, testPool);
    assert.deepEqual(olderPage.messages.map((m) => m.seq), [4, 5, 6, 7]);
    assert.equal(olderPage.hasMore, true);

    const syncPage = await listMessages({
        conversationId: convId,
        userId: USER_C,
        afterSeq: 9,
        limit: 10
    }, testPool);
    assert.deepEqual(syncPage.messages.map((m) => m.seq), [10, 11]);
    assert.equal(syncPage.hasMore, false);

    // 5. Delivery & Read receipts in a dedicated sender->recipient stream verify watermarks, unread_count, and stale non-regression
    const { conversation: rcConv } = await createOrGetDirectConversation({ userAId: USER_A, userBId: USER_B }, testPool);
    for (let i = 1; i <= 5; i += 1) {
        await sendMessage({
            conversationId: rcConv.id,
            senderId: USER_A,
            clientMsgId: crypto.randomUUID(),
            type: "text",
            body: `Receipt item ${i}`
        }, testPool);
    }

    const delivered = await markDelivered({ conversationId: rcConv.id, userId: USER_B, upToSeq: 5 }, testPool);
    assert.equal(delivered.lastDeliveredSeq, 5);

    const partialRead = await markRead({ conversationId: rcConv.id, userId: USER_B, upToSeq: 3 }, testPool);
    assert.equal(partialRead.lastReadSeq, 3);
    assert.equal(partialRead.unreadCount, 2);

    const staleRead = await markRead({ conversationId: rcConv.id, userId: USER_B, upToSeq: 2 }, testPool);
    assert.equal(staleRead.lastReadSeq, 3);
    assert.equal(staleRead.unreadCount, 2);

    const fullRead = await markRead({ conversationId: rcConv.id, userId: USER_B, upToSeq: 5 }, testPool);
    assert.equal(fullRead.lastReadSeq, 5);
    assert.equal(fullRead.unreadCount, 0);

    const watermarks = await getConversationReadWatermarks({ conversationId: rcConv.id, userId: USER_A }, testPool);
    const bMark = watermarks.find((w) => w.userId === USER_B);
    assert.equal(bMark.lastDeliveredSeq, 5);
    assert.equal(bMark.lastReadSeq, 5);

    // 6. Edit & Soft-Delete preserve seq while clearing sensitive content
    const edited = await editMessage({ messageId: firstSend.message.id, senderId: USER_A, body: "Edited body" }, testPool);
    assert.equal(edited.body, "Edited body");
    assert.ok(edited.editedAt);

    await assert.rejects(
        () => editMessage({ messageId: firstSend.message.id, senderId: USER_C, body: "Hijack" }, testPool),
        (err) => err.statusCode === 403
    );

    const deleted = await softDeleteMessage({ messageId: firstSend.message.id, actorId: USER_A }, testPool);
    assert.equal(deleted.body, null);
    assert.equal(deleted.seq, 11);
    assert.ok(deleted.deletedAt);

    await assert.rejects(
        () => editMessage({ messageId: firstSend.message.id, senderId: USER_A, body: "After delete" }, testPool),
        (err) => err.statusCode === 409
    );

    // Unauthorized sender blocked
    await assert.rejects(
        () => sendMessage({
            conversationId: convId,
            senderId: USER_B,
            clientMsgId: crypto.randomUUID(),
            type: "text",
            body: "Not in conversation"
        }, testPool),
        (err) => err.statusCode === 403 && err.code === "FORBIDDEN_PARTICIPANT"
    );
});
