import { getDbPool, runInActorTransaction } from "../config/db.js";
import { AppError, requireUuid } from "../utils/errors.js";

const ALLOWED_MESSAGE_TYPES = new Set(["text", "media", "location", "system"]);
const MAX_BODY_LENGTH = 4000;
const MAX_PAGE_LIMIT = 100;

function mapPgMessageError(error) {
    const msg = error?.message || "";
    if (msg.includes("CONVERSATION_NOT_FOUND")) {
        return new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
    }
    if (msg.includes("FORBIDDEN_PARTICIPANT")) {
        return new AppError(403, "FORBIDDEN_PARTICIPANT", "User is not an active participant in this conversation");
    }
    if (msg.includes("INVALID_REPLY_TARGET")) {
        return new AppError(400, "INVALID_REPLY_TARGET", "Reply target message does not belong to this conversation");
    }
    return error;
}

/**
 * Persist a message atomically inside messaging_service.send_message_tx with monotonic seq and client_msg_id idempotency.
 */
export async function sendMessage(
    {
        conversationId,
        senderId,
        clientMsgId,
        type = "text",
        body = null,
        mediaId = null,
        mediaMetadata = null,
        locationPayload = null,
        replyToMessageId = null
    },
    db = null
) {
    const cid = requireUuid(conversationId, "conversationId");
    const sid = requireUuid(senderId, "senderId");
    const cmid = requireUuid(clientMsgId, "clientMsgId");

    if (!ALLOWED_MESSAGE_TYPES.has(type)) {
        throw new AppError(400, "INVALID_MESSAGE_TYPE", "Unsupported message type");
    }

    let cleanBody = null;
    if (body !== null && body !== undefined) {
        if (typeof body !== "string" || body.length > MAX_BODY_LENGTH) {
            throw new AppError(400, "INVALID_MESSAGE_BODY", `Message body must be <= ${MAX_BODY_LENGTH} characters`);
        }
        cleanBody = body.trim() ? body : null;
    }

    const cleanMediaId = mediaId ? requireUuid(mediaId, "mediaId") : null;
    const cleanReplyId = replyToMessageId ? requireUuid(replyToMessageId, "replyToMessageId") : null;

    if (!cleanBody && !cleanMediaId && !locationPayload) {
        throw new AppError(400, "EMPTY_MESSAGE", "Message must include text, media, or location payload");
    }

    try {
        return await runInActorTransaction(sid, db, async (client) => {
            const res = await client.query(
                `
                SELECT *
                FROM messaging_service.send_message_tx(
                    $1::uuid,
                    $2::uuid,
                    $3::uuid,
                    $4::varchar,
                    $5::text,
                    $6::uuid,
                    $7::jsonb,
                    $8::jsonb,
                    $9::uuid
                )
                `,
                [
                    cid,
                    sid,
                    cmid,
                    type,
                    cleanBody,
                    cleanMediaId,
                    mediaMetadata ? JSON.stringify(mediaMetadata) : null,
                    locationPayload ? JSON.stringify(locationPayload) : null,
                    cleanReplyId
                ]
            );

            const row = res.rows[0];
            return {
                message: {
                    id: row.message_id,
                    conversationId: row.conversation_id,
                    seq: Number(row.seq),
                    senderId: row.sender_id,
                    clientMsgId: row.client_msg_id,
                    type: row.type,
                    body: row.body,
                    mediaId: row.media_id,
                    mediaMetadata: row.media_metadata,
                    locationPayload: row.location_payload,
                    replyToMessageId: row.reply_to_message_id,
                    editedAt: row.edited_at,
                    deletedAt: row.deleted_at,
                    createdAt: row.created_at
                },
                duplicate: Boolean(row.was_duplicate)
            };
        });
    } catch (error) {
        throw mapPgMessageError(error);
    }
}

/**
 * Cursor-based keyset pagination for message history (beforeSeq) and missed-message reconnect sync (afterSeq).
 */
export async function listMessages(
    { conversationId, userId, beforeSeq = null, afterSeq = null, limit = 50 },
    db = getDbPool()
) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");

    if (beforeSeq !== null && beforeSeq !== undefined && afterSeq !== null && afterSeq !== undefined) {
        throw new AppError(400, "INVALID_CURSOR", "Provide either beforeSeq or afterSeq, not both");
    }

    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), MAX_PAGE_LIMIT);

    return runInActorTransaction(uid, db, async (client) => {
        const participantRes = await client.query(
            `
            SELECT cp.is_active, COALESCE(ucs.cleared_before_seq, 0) AS cleared_before_seq
            FROM messaging_service.conversation_participants cp
            LEFT JOIN messaging_service.user_conversation_state ucs
                ON ucs.conversation_id = cp.conversation_id AND ucs.user_id = cp.user_id
            WHERE cp.conversation_id = $1 AND cp.user_id = $2
            `,
            [cid, uid]
        );

        const part = participantRes.rows[0];
        if (!part || part.is_active !== true) {
            throw new AppError(403, "FORBIDDEN_PARTICIPANT", "User is not an active participant in this conversation");
        }

        const clearedBeforeSeq = Number(part.cleared_before_seq || 0);

        if (afterSeq !== null && afterSeq !== undefined) {
            const parsedAfter = Number(afterSeq);
            if (!Number.isInteger(parsedAfter) || parsedAfter < 0) {
                throw new AppError(400, "INVALID_CURSOR", "afterSeq must be a non-negative integer");
            }
            const effectiveFloor = Math.max(clearedBeforeSeq, parsedAfter);
            const res = await client.query(
                `
                SELECT *
                FROM messaging_service.messages
                WHERE conversation_id = $1
                  AND seq > $2
                ORDER BY seq ASC
                LIMIT $3
                `,
                [cid, effectiveFloor, safeLimit + 1]
            );

            const hasMore = res.rows.length > safeLimit;
            const rows = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
            return {
                messages: rows.map(mapMessageRow),
                hasMore,
                nextCursorSeq: rows.length ? Number(rows[rows.length - 1].seq) : null
            };
        }

        let rowsRes;
        if (beforeSeq !== null && beforeSeq !== undefined) {
            const parsedBefore = Number(beforeSeq);
            if (!Number.isInteger(parsedBefore) || parsedBefore <= 0) {
                throw new AppError(400, "INVALID_CURSOR", "beforeSeq must be a positive integer");
            }
            rowsRes = await client.query(
                `
                SELECT *
                FROM messaging_service.messages
                WHERE conversation_id = $1
                  AND seq > $2
                  AND seq < $3
                ORDER BY seq DESC
                LIMIT $4
                `,
                [cid, clearedBeforeSeq, parsedBefore, safeLimit + 1]
            );
        } else {
            rowsRes = await client.query(
                `
                SELECT *
                FROM messaging_service.messages
                WHERE conversation_id = $1
                  AND seq > $2
                ORDER BY seq DESC
                LIMIT $3
                `,
                [cid, clearedBeforeSeq, safeLimit + 1]
            );
        }

        const hasMore = rowsRes.rows.length > safeLimit;
        const slicedDesc = hasMore ? rowsRes.rows.slice(0, safeLimit) : rowsRes.rows;
        const chronological = slicedDesc.slice().reverse().map(mapMessageRow);

        return {
            messages: chronological,
            hasMore,
            nextCursorSeq: chronological.length ? chronological[0].seq : null
        };
    });
}

/**
 * Edit an existing non-deleted text message owned by senderId.
 */
export async function editMessage({ messageId, senderId, body }, db = null) {
    const mid = requireUuid(messageId, "messageId");
    const sid = requireUuid(senderId, "senderId");

    if (typeof body !== "string" || !body.trim() || body.length > MAX_BODY_LENGTH) {
        throw new AppError(400, "INVALID_MESSAGE_BODY", `Message body must be 1-${MAX_BODY_LENGTH} characters`);
    }

    return runInActorTransaction(sid, db, async (client) => {
        const existingRes = await client.query(
            `SELECT * FROM messaging_service.messages WHERE id = $1 FOR UPDATE`,
            [mid]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
            throw new AppError(404, "MESSAGE_NOT_FOUND", "Message not found");
        }
        if (existing.sender_id !== sid) {
            throw new AppError(403, "FORBIDDEN_EDIT", "Only the sender can edit this message");
        }
        if (existing.deleted_at) {
            throw new AppError(409, "MESSAGE_DELETED", "Deleted messages cannot be edited");
        }
        if (existing.type !== "text") {
            throw new AppError(400, "UNEDITABLE_MESSAGE_TYPE", "Only text messages can be edited");
        }

        const updatedRes = await client.query(
            `
            UPDATE messaging_service.messages
            SET body = $2, edited_at = NOW()
            WHERE id = $1
            RETURNING *
            `,
            [mid, body]
        );
        const updated = updatedRes.rows[0];

        await client.query(
            `
            UPDATE messaging_service.conversations
            SET last_message_preview = $2, updated_at = NOW()
            WHERE id = $1 AND last_message_id = $3
            `,
            [updated.conversation_id, body.trim().slice(0, 160), updated.id]
        );

        return mapMessageRow(updated);
    });
}

/**
 * Soft-delete a message while clearing content and preserving seq monotonicity.
 */
export async function softDeleteMessage({ messageId, actorId, allowAnySender = false }, db = null) {
    const mid = requireUuid(messageId, "messageId");
    const aid = requireUuid(actorId, "actorId");

    return runInActorTransaction(aid, db, async (client) => {
        const existingRes = await client.query(
            `SELECT * FROM messaging_service.messages WHERE id = $1 FOR UPDATE`,
            [mid]
        );
        const existing = existingRes.rows[0];
        if (!existing) {
            throw new AppError(404, "MESSAGE_NOT_FOUND", "Message not found");
        }
        if (!allowAnySender && existing.sender_id !== aid) {
            throw new AppError(403, "FORBIDDEN_DELETE", "You are not authorized to delete this message");
        }
        if (existing.deleted_at) {
            return mapMessageRow(existing);
        }

        const delRes = await client.query(
            `
            UPDATE messaging_service.messages
            SET
                deleted_at = NOW(),
                deleted_by = $2,
                body = NULL,
                media_id = NULL,
                media_metadata = NULL,
                location_payload = NULL
            WHERE id = $1
            RETURNING *
            `,
            [mid, aid]
        );
        const deleted = delRes.rows[0];

        await client.query(
            `
            UPDATE messaging_service.conversations
            SET last_message_preview = '[Message deleted]', updated_at = NOW()
            WHERE id = $1 AND last_message_id = $2
            `,
            [deleted.conversation_id, deleted.id]
        );

        return mapMessageRow(deleted);
    });
}

export async function getMessageById(messageId, db = getDbPool(), options = {}) {
    const mid = requireUuid(messageId, "messageId");
    const actorId = options?.actorId ?? null;
    const sql = `SELECT * FROM messaging_service.messages WHERE id = $1`;
    const res = actorId
        ? await runInActorTransaction(actorId, db, (client) => client.query(sql, [mid]))
        : await db.query(sql, [mid]);
    return res.rows[0] ? mapMessageRow(res.rows[0]) : null;
}

function mapMessageRow(row) {
    return {
        id: row.id,
        conversationId: row.conversation_id,
        seq: Number(row.seq),
        senderId: row.sender_id,
        clientMsgId: row.client_msg_id,
        type: row.type,
        body: row.body,
        mediaId: row.media_id,
        mediaMetadata: row.media_metadata,
        locationPayload: row.location_payload,
        replyToMessageId: row.reply_to_message_id,
        editedAt: row.edited_at,
        deletedAt: row.deleted_at,
        createdAt: row.created_at
    };
}
