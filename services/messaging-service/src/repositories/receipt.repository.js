import { getDbPool, runInActorTransaction } from "../config/db.js";
import { AppError, requireUuid } from "../utils/errors.js";

async function assertParticipantAndConversationMaxSeq(client, conversationId, userId) {
    const convRes = await client.query(
        `
        SELECT c.last_message_seq, cp.is_active
        FROM messaging_service.conversations c
        LEFT JOIN messaging_service.conversation_participants cp
            ON cp.conversation_id = c.id AND cp.user_id = $2
        WHERE c.id = $1
        `,
        [conversationId, userId]
    );

    const row = convRes.rows[0];
    if (!row) {
        throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
    }
    if (row.is_active !== true) {
        throw new AppError(403, "FORBIDDEN_PARTICIPANT", "User is not an active participant");
    }
    return Number(row.last_message_seq || 0);
}

/**
 * Persist recipient delivery acknowledgement up to upToSeq (never inferred from broadcast alone).
 */
export async function markDelivered({ conversationId, userId, upToSeq }, db = null) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");
    const requestedSeq = Number(upToSeq);

    if (!Number.isInteger(requestedSeq) || requestedSeq < 0) {
        throw new AppError(400, "INVALID_SEQUENCE", "upToSeq must be a non-negative integer");
    }

    return runInActorTransaction(uid, db, async (client) => {
        const maxSeq = await assertParticipantAndConversationMaxSeq(client, cid, uid);
        const effectiveSeq = Math.min(requestedSeq, maxSeq);

        if (effectiveSeq === 0) {
            return { conversationId: cid, userId: uid, lastDeliveredSeq: 0, updatedReceipts: 0 };
        }

        const receiptRes = await client.query(
            `
            INSERT INTO messaging_service.message_receipts (message_id, conversation_id, user_id, delivered_at, updated_at)
            SELECT m.id, m.conversation_id, $2, NOW(), NOW()
            FROM messaging_service.messages m
            WHERE m.conversation_id = $1
              AND m.seq <= $3
              AND m.sender_id <> $2
            ON CONFLICT (message_id, user_id) DO UPDATE
            SET
                delivered_at = COALESCE(messaging_service.message_receipts.delivered_at, EXCLUDED.delivered_at),
                updated_at = NOW()
            `,
            [cid, uid, effectiveSeq]
        );

        const stateRes = await client.query(
            `
            INSERT INTO messaging_service.user_conversation_state (
                conversation_id, user_id, last_delivered_seq, updated_at
            )
            VALUES ($1, $2, $3, NOW())
            ON CONFLICT (conversation_id, user_id) DO UPDATE
            SET
                last_delivered_seq = GREATEST(messaging_service.user_conversation_state.last_delivered_seq, $3),
                updated_at = NOW()
            RETURNING last_delivered_seq, last_read_seq, unread_count
            `,
            [cid, uid, effectiveSeq]
        );

        return {
            conversationId: cid,
            userId: uid,
            lastDeliveredSeq: Number(stateRes.rows[0].last_delivered_seq),
            lastReadSeq: Number(stateRes.rows[0].last_read_seq),
            unreadCount: stateRes.rows[0].unread_count,
            updatedReceipts: receiptRes.rowCount
        };
    });
}

/**
 * Persist read receipts up to upToSeq, backfill delivered_at if missing, and recompute unread_count accurately.
 */
export async function markRead({ conversationId, userId, upToSeq }, db = null) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");
    const requestedSeq = Number(upToSeq);

    if (!Number.isInteger(requestedSeq) || requestedSeq < 0) {
        throw new AppError(400, "INVALID_SEQUENCE", "upToSeq must be a non-negative integer");
    }

    return runInActorTransaction(uid, db, async (client) => {
        const maxSeq = await assertParticipantAndConversationMaxSeq(client, cid, uid);
        const effectiveSeq = Math.min(requestedSeq, maxSeq);

        if (effectiveSeq === 0) {
            return { conversationId: cid, userId: uid, lastReadSeq: 0, unreadCount: 0, updatedReceipts: 0 };
        }

        const receiptRes = await client.query(
            `
            INSERT INTO messaging_service.message_receipts (message_id, conversation_id, user_id, delivered_at, read_at, updated_at)
            SELECT m.id, m.conversation_id, $2, NOW(), NOW(), NOW()
            FROM messaging_service.messages m
            WHERE m.conversation_id = $1
              AND m.seq <= $3
              AND m.sender_id <> $2
            ON CONFLICT (message_id, user_id) DO UPDATE
            SET
                delivered_at = COALESCE(messaging_service.message_receipts.delivered_at, NOW()),
                read_at = COALESCE(messaging_service.message_receipts.read_at, NOW()),
                updated_at = NOW()
            `,
            [cid, uid, effectiveSeq]
        );

        const stateUpsert = await client.query(
            `
            INSERT INTO messaging_service.user_conversation_state (
                conversation_id, user_id, last_delivered_seq, last_read_seq, unread_count, updated_at
            )
            VALUES ($1, $2, $3, $3, 0, NOW())
            ON CONFLICT (conversation_id, user_id) DO UPDATE
            SET
                last_delivered_seq = GREATEST(messaging_service.user_conversation_state.last_delivered_seq, $3),
                last_read_seq = GREATEST(messaging_service.user_conversation_state.last_read_seq, $3),
                updated_at = NOW()
            RETURNING last_delivered_seq, last_read_seq
            `,
            [cid, uid, effectiveSeq]
        );

        const effectiveReadSeq = Number(stateUpsert.rows[0].last_read_seq);

        const unreadRes = await client.query(
            `
            SELECT COUNT(*)::int AS cnt
            FROM messaging_service.messages m
            WHERE m.conversation_id = $1
              AND m.seq > $2
              AND m.sender_id <> $3
              AND m.deleted_at IS NULL
            `,
            [cid, effectiveReadSeq, uid]
        );
        const unreadCount = unreadRes.rows[0].cnt;

        await client.query(
            `
            UPDATE messaging_service.user_conversation_state
            SET unread_count = $3, updated_at = NOW()
            WHERE conversation_id = $1 AND user_id = $2
            `,
            [cid, uid, unreadCount]
        );

        return {
            conversationId: cid,
            userId: uid,
            lastDeliveredSeq: Number(stateUpsert.rows[0].last_delivered_seq),
            lastReadSeq: effectiveReadSeq,
            unreadCount,
            updatedReceipts: receiptRes.rowCount
        };
    });
}

/**
 * Retrieve delivery/read watermarks for active participants in a conversation.
 */
export async function getConversationReadWatermarks({ conversationId, userId }, db = getDbPool()) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");

    return runInActorTransaction(uid, db, async (client) => {
        const participantCheck = await client.query(
            `
            SELECT 1
            FROM messaging_service.conversation_participants
            WHERE conversation_id = $1 AND user_id = $2 AND is_active = TRUE
            `,
            [cid, uid]
        );
        if (participantCheck.rowCount === 0) {
            throw new AppError(403, "FORBIDDEN_PARTICIPANT", "User is not an active participant");
        }

        const res = await client.query(
            `
            SELECT
                ucs.user_id,
                ucs.last_delivered_seq,
                ucs.last_read_seq,
                ucs.updated_at
            FROM messaging_service.user_conversation_state ucs
            INNER JOIN messaging_service.conversation_participants cp
                ON cp.conversation_id = ucs.conversation_id AND cp.user_id = ucs.user_id AND cp.is_active = TRUE
            WHERE ucs.conversation_id = $1
            `,
            [cid]
        );

        return res.rows.map((r) => ({
            userId: r.user_id,
            lastDeliveredSeq: Number(r.last_delivered_seq),
            lastReadSeq: Number(r.last_read_seq),
            updatedAt: r.updated_at
        }));
    });
}
