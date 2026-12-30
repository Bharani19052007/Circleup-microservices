import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

import { createDbPool, withTransaction, withActorTransaction } from "../src/config/db.js";
import { migrateUp } from "../src/config/migrate.js";
import {
    createOrGetDirectConversation,
    createOrGetGroupConversation,
    getConversationById,
    getConversationForParticipant,
    listActiveParticipantIds,
    listConversationPeerIds,
    listUserConversations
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RLS_SQL_PATH = path.resolve(__dirname, "../migrations/003_proposed_least_privilege_rls.sql");
const ADMIN_URL =
    process.env.MESSAGING_TEST_ADMIN_URL ||
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const TEST_DB_NAME = `circleup_msg_rls_${Date.now()}_${process.pid}`;
const APP_PW = crypto.randomBytes(16).toString("hex");

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";
const USER_C = "33333333-3333-4333-8333-333333333333";
const GROUP_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let adminPool = null;
let ownerPool = null;
let appPool = null;
let dbReachable = false;

function buildDbUrl(dbName, user = null, password = null) {
    const u = new URL(ADMIN_URL);
    u.pathname = `/${dbName}`;
    if (user) u.username = user;
    if (password) u.password = password;
    return u.toString();
}

before(async () => {
    adminPool = new pg.Pool({ connectionString: ADMIN_URL, connectionTimeoutMillis: 2500 });
    try {
        await adminPool.query("SELECT 1");
        dbReachable = true;
    } catch {
        dbReachable = false;
        return;
    }

    await adminPool.query(`CREATE DATABASE "${TEST_DB_NAME}"`);
    ownerPool = createDbPool({ connectionString: buildDbUrl(TEST_DB_NAME), max: 4 });
    await ownerPool.query(`
        DO $$
        BEGIN
            BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
            BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
            BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END;
        END $$;
    `);
    await migrateUp(ownerPool);

    const rlsSql = fs.readFileSync(RLS_SQL_PATH, "utf8");
    await ownerPool.query(rlsSql);
    await ownerPool.query(`ALTER ROLE messaging_app WITH LOGIN PASSWORD '${APP_PW}'`);
    await ownerPool.query(`GRANT CONNECT ON DATABASE "${TEST_DB_NAME}" TO messaging_app`);

    // Pool size = 1 guarantees consecutive requests reuse the exact same physical backend connection!
    appPool = createDbPool({
        connectionString: buildDbUrl(TEST_DB_NAME, "messaging_app", APP_PW),
        max: 1
    });
});

after(async () => {
    if (appPool) await appPool.end();
    if (ownerPool) await ownerPool.end();
    if (adminPool && dbReachable) {
        await adminPool.query(
            `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
            [TEST_DB_NAME]
        ).catch(() => {});
        await adminPool.query(`DROP DATABASE IF EXISTS "${TEST_DB_NAME}"`).catch(() => {});
    }
    if (adminPool) await adminPool.end();
});

test("messaging_app role enforces least privilege, non-recursive RLS, pool isolation, and SECURITY DEFINER boundaries", async (t) => {
    if (!dbReachable) {
        return t.skip("PostgreSQL server unavailable in current environment");
    }

    // 1. Role attributes & forbidden privileges
    const roleRes = await ownerPool.query(`
        SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
        FROM pg_roles WHERE rolname = 'messaging_app'
    `);
    assert.deepEqual(roleRes.rows[0], {
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false
    });

    await assert.rejects(() => appPool.query("SELECT * FROM messaging_service.schema_migrations"), /permission denied/);
    await assert.rejects(() => appPool.query("CREATE TABLE messaging_service.evil (id int)"), /permission denied/);
    await assert.rejects(() => appPool.query("DELETE FROM messaging_service.messages"), /permission denied/);

    // 2. SECURITY DEFINER function privilege matrix (search_path='', PUBLIC/anon/authenticated revoked)
    const fnRes = await ownerPool.query(`
        SELECT proname, prosecdef, proconfig,
               has_function_privilege('public', oid, 'EXECUTE') AS pub_exec,
               has_function_privilege('anon', oid, 'EXECUTE') AS anon_exec,
               has_function_privilege('authenticated', oid, 'EXECUTE') AS auth_exec,
               has_function_privilege('messaging_app', oid, 'EXECUTE') AS app_exec
        FROM pg_proc
        WHERE pronamespace = to_regnamespace('messaging_service')
          AND proname IN ('is_active_participant', 'is_active_group_owner', 'has_any_participant', 'get_conversation_type_and_group', 'sync_verified_group_conversation')
        ORDER BY proname
    `);
    assert.equal(fnRes.rows.length, 5);
    for (const row of fnRes.rows) {
        assert.equal(row.prosecdef, true);
        assert.deepEqual(row.proconfig, ['search_path=""']);
        assert.equal(row.pub_exec, false);
        assert.equal(row.anon_exec, false);
        assert.equal(row.auth_exec, false);
        assert.equal(row.app_exec, true);
    }

    // 3. Missing actor context fails closed across all 5 tables
    for (const tbl of ["conversations", "conversation_participants", "messages", "message_receipts", "user_conversation_state"]) {
        const res = await appPool.query(`SELECT * FROM messaging_service.${tbl}`);
        assert.equal(res.rows.length, 0, `Missing actor context must see 0 rows in ${tbl}`);
    }

    // 4. Direct conversation, message send, idempotency, history, receipts as messaging_app
    const dm = await createOrGetDirectConversation({ userAId: USER_A, userBId: USER_B }, appPool);
    assert.equal(dm.created, true);
    const convId = dm.conversation.id;

    const cmid = crypto.randomUUID();
    const sent1 = await sendMessage({
        conversationId: convId,
        senderId: USER_A,
        clientMsgId: cmid,
        type: "text",
        body: "Hello least privilege"
    }, appPool);
    assert.equal(sent1.message.seq, 1);
    assert.equal(sent1.duplicate, false);

    const dup = await sendMessage({
        conversationId: convId,
        senderId: USER_A,
        clientMsgId: cmid,
        type: "text",
        body: "Hello least privilege"
    }, appPool);
    assert.equal(dup.duplicate, true);
    assert.equal(dup.message.id, sent1.message.id);

    // History & receipts as USER_B on the SAME max=1 pooled connection
    const bHist = await listMessages({ conversationId: convId, userId: USER_B, limit: 10 }, appPool);
    assert.equal(bHist.messages.length, 1);
    const deliv = await markDelivered({ conversationId: convId, userId: USER_B, upToSeq: 1 }, appPool);
    assert.equal(deliv.lastDeliveredSeq, 1);
    const read = await markRead({ conversationId: convId, userId: USER_B, upToSeq: 1 }, appPool);
    assert.equal(read.lastReadSeq, 1);
    assert.equal(read.unreadCount, 0);
    const wm = await getConversationReadWatermarks({ conversationId: convId, userId: USER_A }, appPool);
    assert.equal(wm.find((w) => w.userId === USER_B).lastReadSeq, 1);

    // 5. Outsider USER_C is strictly isolated (no data leak, no send, no list)
    assert.equal(await getConversationById(convId, appPool, { actorId: USER_C }), null);
    assert.equal(await getConversationForParticipant({ conversationId: convId, userId: USER_C }, appPool), null);
    assert.equal((await listUserConversations({ userId: USER_C }, appPool)).conversations.length, 0);
    await assert.rejects(
        () => listMessages({ conversationId: convId, userId: USER_C }, appPool),
        (err) => err.statusCode === 403
    );
    await assert.rejects(
        () => sendMessage({ conversationId: convId, senderId: USER_C, clientMsgId: crypto.randomUUID(), body: "spoof" }, appPool),
        (err) => err?.code === "CONVERSATION_NOT_FOUND" || err?.code === "FORBIDDEN_PARTICIPANT"
    );

    // 6. Cross-user connection-pool isolation (max=1) & rollback hygiene
    const pidA = await withActorTransaction(USER_A, async (c) => (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid, appPool);
    const pidB = await withActorTransaction(USER_B, async (c) => (await c.query("SELECT pg_backend_pid() AS pid")).rows[0].pid, appPool);
    assert.equal(pidA, pidB, "Pool max=1 should reuse the same physical backend connection");
    const leaked = await appPool.query("SELECT NULLIF(current_setting('app.current_user_id', true), '') AS ctx");
    assert.equal(leaked.rows[0].ctx, null, "Actor context must not leak past COMMIT");

    await assert.rejects(() => withActorTransaction(USER_A, async (c) => {
        await sendMessage({ conversationId: convId, senderId: USER_A, clientMsgId: crypto.randomUUID(), body: "rollback me" }, c);
        throw new Error("boom");
    }, appPool), /boom/);
    const afterRollbackCtx = await appPool.query("SELECT NULLIF(current_setting('app.current_user_id', true), '') AS ctx");
    assert.equal(afterRollbackCtx.rows[0].ctx, null, "Actor context must not leak past ROLLBACK");
    const msgAfterRollback = await listMessages({ conversationId: convId, userId: USER_A }, appPool);
    assert.equal(msgAfterRollback.messages.length, 1);

    // 7. Group conversation, owner moderation soft-delete, and verified new-member sync helper
    const grp = await createOrGetGroupConversation(
        { groupId: GROUP_1, title: "RLS Group", createdBy: USER_A, participantIds: [USER_B] },
        appPool
    );
    const bGrpMsg = await sendMessage({
        conversationId: grp.conversation.id,
        senderId: USER_B,
        clientMsgId: crypto.randomUUID(),
        body: "Member msg"
    }, appPool);

    // Owner cannot edit another member's message text (RLS WITH CHECK blocks non-deleted update)
    await assert.rejects(
        () => editMessage({ messageId: bGrpMsg.message.id, senderId: USER_A, body: "Hijack" }, appPool),
        (err) => err.statusCode === 404 || err.statusCode === 403 || /row-level security/i.test(err.message)
    );
    // Owner CAN soft-delete another member's message
    const moderated = await softDeleteMessage({ messageId: bGrpMsg.message.id, actorId: USER_A, allowAnySender: true }, appPool);
    assert.ok(moderated.deletedAt);
    assert.equal(moderated.body, null);

    // Socket participant/peer lookups scoped to actor
    const activeIds = await listActiveParticipantIds(grp.conversation.id, appPool, { actorId: USER_A });
    assert.equal(activeIds.sort().join(","), [USER_A, USER_B].sort().join(","));
    const peerIds = await listConversationPeerIds(USER_A, appPool);
    assert.deepEqual(peerIds, [USER_B]);

    // Missing actor rejected on sync_verified_group_conversation; verified actor C can join group conv
    await assert.rejects(
        () => appPool.query("SELECT * FROM messaging_service.sync_verified_group_conversation($1, 'RLS Group', NULL, 'member')", [GROUP_1]),
        /ACTOR_CONTEXT_REQUIRED/
    );
    const joined = await withActorTransaction(USER_C, async (c) => {
        const meta = await c.query("SELECT * FROM messaging_service.get_conversation_type_and_group($1)", [grp.conversation.id]);
        assert.equal(meta.rows[0].group_id, GROUP_1);
        return c.query("SELECT * FROM messaging_service.sync_verified_group_conversation($1, NULL, NULL, 'member')", [GROUP_1]);
    }, appPool);
    assert.equal(joined.rows[0].id, grp.conversation.id);
    assert.equal((await listUserConversations({ userId: USER_C }, appPool)).conversations.length, 1);

    // Verify no DELETE privilege even inside valid actor transaction
    await assert.rejects(
        () => withTransaction(async (c) => {
            await c.query("SELECT set_config('app.current_user_id', $1, true)", [USER_A]);
            await c.query("DELETE FROM messaging_service.conversations WHERE id = $1", [convId]);
        }, appPool),
        /permission denied/
    );
});
