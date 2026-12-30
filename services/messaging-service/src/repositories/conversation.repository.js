import { getDbPool, runInActorTransaction } from "../config/db.js";
import { AppError, buildDirectPairKey, normalizeUuid, requireUuid } from "../utils/errors.js";

const MAX_CONVERSATIONS_LIMIT = 100;

/**
 * Create or return an existing 1:1 direct conversation between two distinct users.
 */
export async function createOrGetDirectConversation({ userAId, userBId }, db = null) {
    const a = requireUuid(userAId, "userAId");
    const b = requireUuid(userBId, "userBId");
    const pairKey = buildDirectPairKey(a, b);

    return runInActorTransaction(a, db, async (client) => {
        let created = false;
        const insertRes = await client.query(
            `
            INSERT INTO messaging_service.conversations (type, direct_pair_key, created_by)
            VALUES ('direct', $1, $2)
            ON CONFLICT (direct_pair_key) DO NOTHING
            RETURNING *
            `,
            [pairKey, a]
        );

        let conversation = insertRes.rows[0] ?? null;
        if (conversation) {
            created = true;
        } else {
            const selectRes = await client.query(
                `
                SELECT *
                FROM messaging_service.conversations
                WHERE direct_pair_key = $1
                FOR UPDATE
                `,
                [pairKey]
            );
            conversation = selectRes.rows[0];
        }

        for (const uid of [a, b]) {
            await client.query(
                `
                INSERT INTO messaging_service.conversation_participants (conversation_id, user_id, role, is_active, left_at)
                VALUES ($1, $2, 'member', TRUE, NULL)
                ON CONFLICT (conversation_id, user_id) DO UPDATE
                SET is_active = TRUE, left_at = NULL
                `,
                [conversation.id, uid]
            );

            await client.query(
                `
                INSERT INTO messaging_service.user_conversation_state (conversation_id, user_id)
                VALUES ($1, $2)
                ON CONFLICT (conversation_id, user_id) DO NOTHING
                `,
                [conversation.id, uid]
            );
        }

        return { conversation, created };
    });
}

/**
 * Create or sync a group conversation backed by Group Service group_id.
 */
export async function createOrGetGroupConversation(
    { groupId, title = null, avatarUrl = null, createdBy, actorId = createdBy, participantIds = [] },
    db = null
) {
    const gid = requireUuid(groupId, "groupId");
    const creator = requireUuid(createdBy, "createdBy");
    const effectiveActor = requireUuid(actorId, "actorId");
    const cleanTitle = typeof title === "string" && title.trim() ? title.trim().slice(0, 120) : null;
    const cleanAvatar = typeof avatarUrl === "string" && avatarUrl.trim() ? avatarUrl.trim() : null;

    const uniqueMembers = new Set([creator]);
    for (const pid of participantIds) {
        uniqueMembers.add(requireUuid(pid, "participantId"));
    }

    return runInActorTransaction(effectiveActor, db, async (client) => {
        const res = await client.query(
            `
            INSERT INTO messaging_service.conversations (type, group_id, title, avatar_url, created_by)
            VALUES ('group', $1, $2, $3, $4)
            ON CONFLICT (group_id) DO UPDATE
            SET
                title = COALESCE(EXCLUDED.title, messaging_service.conversations.title),
                avatar_url = COALESCE(EXCLUDED.avatar_url, messaging_service.conversations.avatar_url),
                updated_at = NOW()
            RETURNING *, (xmax = 0) AS inserted_flag
            `,
            [gid, cleanTitle, cleanAvatar, creator]
        );

        const row = res.rows[0];
        const created = Boolean(row.inserted_flag);
        delete row.inserted_flag;

        for (const uid of uniqueMembers) {
            const role = uid === creator ? "owner" : "member";
            await client.query(
                `
                INSERT INTO messaging_service.conversation_participants (conversation_id, user_id, role, is_active, left_at)
                VALUES ($1, $2, $3, TRUE, NULL)
                ON CONFLICT (conversation_id, user_id) DO UPDATE
                SET is_active = TRUE, left_at = NULL
                `,
                [row.id, uid, role]
            );

            await client.query(
                `
                INSERT INTO messaging_service.user_conversation_state (conversation_id, user_id)
                VALUES ($1, $2)
                ON CONFLICT (conversation_id, user_id) DO NOTHING
                `,
                [row.id, uid]
            );
        }

        return { conversation: row, created };
    });
}

/**
 * Sync or create a group conversation via migration 003's SECURITY DEFINER helper
 * after Group Service CheckMembership has already been verified for userId.
 */
export async function syncVerifiedGroupConversation(
    { groupId, title = null, avatarUrl = null, userId, role = "member" },
    db = null
) {
    const gid = requireUuid(groupId, "groupId");
    const uid = requireUuid(userId, "userId");
    if (!["member", "owner"].includes(role)) {
        throw new AppError(400, "INVALID_ARGUMENT", "Role must be member or owner");
    }
    const cleanTitle = typeof title === "string" && title.trim() ? title.trim().slice(0, 120) : null;
    const cleanAvatar = typeof avatarUrl === "string" && avatarUrl.trim() ? avatarUrl.trim() : null;

    return runInActorTransaction(uid, db, async (client) => {
        const res = await client.query(
            `SELECT * FROM messaging_service.sync_verified_group_conversation($1, $2, $3, $4)`,
            [gid, cleanTitle, cleanAvatar, role]
        );
        const row = res.rows[0];
        const createdAtMs = row?.created_at ? new Date(row.created_at).getTime() : NaN;
        const updatedAtMs = row?.updated_at ? new Date(row.updated_at).getTime() : NaN;
        const created = Boolean(
            row &&
            row.created_by === uid &&
            Number.isFinite(createdAtMs) &&
            createdAtMs === updatedAtMs
        );
        return { conversation: row, created };
    });
}

/**
 * Add or re-activate a participant inside an existing conversation.
 */
export async function upsertParticipant({ conversationId, userId, role = "member", actorId = userId }, db = null) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");
    const effectiveActor = requireUuid(actorId, "actorId");
    if (!["member", "owner"].includes(role)) {
        throw new AppError(400, "INVALID_ARGUMENT", "Role must be member or owner");
    }

    return runInActorTransaction(effectiveActor, db, async (client) => {
        const res = await client.query(
            `
            INSERT INTO messaging_service.conversation_participants (conversation_id, user_id, role, is_active, left_at)
            VALUES ($1, $2, $3, TRUE, NULL)
            ON CONFLICT (conversation_id, user_id) DO UPDATE
            SET role = EXCLUDED.role, is_active = TRUE, left_at = NULL
            RETURNING *
            `,
            [cid, uid, role]
        );

        await client.query(
            `
            INSERT INTO messaging_service.user_conversation_state (conversation_id, user_id)
            VALUES ($1, $2)
            ON CONFLICT (conversation_id, user_id) DO NOTHING
            `,
            [cid, uid]
        );

        return res.rows[0];
    });
}

/**
 * Soft-remove a participant from future conversation reads/writes.
 */
export async function deactivateParticipant({ conversationId, userId, actorId = userId }, db = getDbPool()) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");
    const effectiveActor = requireUuid(actorId, "actorId");

    return runInActorTransaction(effectiveActor, db, async (client) => {
        const res = await client.query(
            `
            UPDATE messaging_service.conversation_participants
            SET is_active = FALSE, left_at = NOW()
            WHERE conversation_id = $1 AND user_id = $2 AND is_active = TRUE
            RETURNING *
            `,
            [cid, uid]
        );

        return res.rows[0] ?? null;
    });
}

/**
 * Fetch raw conversation row by ID (scoped to actorId when supplied).
 */
export async function getConversationById(conversationId, db = getDbPool(), options = {}) {
    const cid = requireUuid(conversationId, "conversationId");
    const actorId = options?.actorId ?? null;
    const sql = `SELECT * FROM messaging_service.conversations WHERE id = $1`;
    const res = actorId
        ? await runInActorTransaction(actorId, db, (client) => client.query(sql, [cid]))
        : await db.query(sql, [cid]);
    return res.rows[0] ?? null;
}

/**
 * Fetch conversation metadata strictly if the user is an active participant.
 */
export async function getConversationForParticipant({ conversationId, userId }, db = getDbPool()) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");

    return runInActorTransaction(uid, db, async (client) => {
        const res = await client.query(
            `
            SELECT
                c.*,
                cp.role AS participant_role,
                cp.muted_until,
                COALESCE(ucs.unread_count, 0) AS unread_count,
                COALESCE(ucs.last_delivered_seq, 0) AS last_delivered_seq,
                COALESCE(ucs.last_read_seq, 0) AS last_read_seq,
                ucs.pinned_at,
                ucs.archived_at
            FROM messaging_service.conversations c
            INNER JOIN messaging_service.conversation_participants cp
                ON cp.conversation_id = c.id AND cp.user_id = $2 AND cp.is_active = TRUE
            LEFT JOIN messaging_service.user_conversation_state ucs
                ON ucs.conversation_id = c.id AND ucs.user_id = $2
            WHERE c.id = $1
            `,
            [cid, uid]
        );

        return res.rows[0] ?? null;
    });
}

/**
 * List user conversations ordered by pinned first, then latest activity, with keyset cursor pagination.
 */
export async function listUserConversations(
    { userId, filter = "all", cursorUpdatedAt = null, cursorId = null, limit = 30 },
    db = getDbPool()
) {
    const uid = requireUuid(userId, "userId");
    const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), MAX_CONVERSATIONS_LIMIT);

    const conditions = ["cp.user_id = $1", "cp.is_active = TRUE"];
    const params = [uid];

    if (filter === "archived") {
        conditions.push("ucs.archived_at IS NOT NULL");
    } else {
        conditions.push("ucs.archived_at IS NULL");
        if (filter === "unread") {
            conditions.push("COALESCE(ucs.unread_count, 0) > 0");
        } else if (filter === "direct" || filter === "group") {
            params.push(filter);
            conditions.push(`c.type = $${params.length}`);
        }
    }

    if (cursorUpdatedAt && cursorId) {
        const normalizedCursorId = requireUuid(cursorId, "cursorId");
        params.push(cursorUpdatedAt, normalizedCursorId);
        conditions.push(
            `(COALESCE(c.last_message_at, c.updated_at), c.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`
        );
    }

    params.push(safeLimit + 1);

    const res = await runInActorTransaction(uid, db, (client) => client.query(
        `
        SELECT
            c.*,
            cp.role AS participant_role,
            cp.muted_until,
            COALESCE(ucs.unread_count, 0) AS unread_count,
            COALESCE(ucs.last_delivered_seq, 0) AS last_delivered_seq,
            COALESCE(ucs.last_read_seq, 0) AS last_read_seq,
            ucs.pinned_at,
            ucs.archived_at
        FROM messaging_service.conversation_participants cp
        INNER JOIN messaging_service.conversations c
            ON c.id = cp.conversation_id
        LEFT JOIN messaging_service.user_conversation_state ucs
            ON ucs.conversation_id = c.id AND ucs.user_id = $1
        WHERE ${conditions.join(" AND ")}
        ORDER BY
            (ucs.pinned_at IS NOT NULL) DESC,
            ucs.pinned_at DESC NULLS LAST,
            COALESCE(c.last_message_at, c.updated_at) DESC,
            c.id DESC
        LIMIT $${params.length}
        `,
        params
    ));

    const hasMore = res.rows.length > safeLimit;
    const conversations = hasMore ? res.rows.slice(0, safeLimit) : res.rows;
    const last = conversations[conversations.length - 1] ?? null;

    return {
        conversations,
        hasMore,
        nextCursor: last
            ? {
                  updatedAt: last.last_message_at || last.updated_at,
                  id: normalizeUuid(last.id)
              }
            : null
    };
}

/**
 * Update per-user conversation metadata (pin, archive, mute).
 */
export async function updateUserConversationState(
    { conversationId, userId, pinned, archived, mutedUntil },
    db = null
) {
    const cid = requireUuid(conversationId, "conversationId");
    const uid = requireUuid(userId, "userId");

    return runInActorTransaction(uid, db, async (client) => {
        const partRes = await client.query(
            `
            SELECT 1
            FROM messaging_service.conversation_participants
            WHERE conversation_id = $1 AND user_id = $2 AND is_active = TRUE
            `,
            [cid, uid]
        );
        if (partRes.rowCount === 0) {
            throw new AppError(403, "FORBIDDEN_PARTICIPANT", "User is not an active participant");
        }

        if (mutedUntil !== undefined) {
            await client.query(
                `
                UPDATE messaging_service.conversation_participants
                SET muted_until = $3
                WHERE conversation_id = $1 AND user_id = $2
                `,
                [cid, uid, mutedUntil]
            );
        }

        const stateRes = await client.query(
            `
            INSERT INTO messaging_service.user_conversation_state (conversation_id, user_id, pinned_at, archived_at, updated_at)
            VALUES (
                $1,
                $2,
                CASE WHEN $3::boolean IS TRUE THEN NOW() ELSE NULL END,
                CASE WHEN $4::boolean IS TRUE THEN NOW() ELSE NULL END,
                NOW()
            )
            ON CONFLICT (conversation_id, user_id) DO UPDATE
            SET
                pinned_at = CASE
                    WHEN $3::boolean IS NULL THEN messaging_service.user_conversation_state.pinned_at
                    WHEN $3::boolean IS TRUE THEN COALESCE(messaging_service.user_conversation_state.pinned_at, NOW())
                    ELSE NULL
                END,
                archived_at = CASE
                    WHEN $4::boolean IS NULL THEN messaging_service.user_conversation_state.archived_at
                    WHEN $4::boolean IS TRUE THEN COALESCE(messaging_service.user_conversation_state.archived_at, NOW())
                    ELSE NULL
                END,
                updated_at = NOW()
            RETURNING *
            `,
            [cid, uid, pinned ?? null, archived ?? null]
        );

        return stateRes.rows[0];
    });
}

/**
 * List normalized UUIDs of all active participants in a conversation.
 */
export async function listActiveParticipantIds(conversationId, db = getDbPool(), options = {}) {
    const cid = requireUuid(conversationId, "conversationId");
    const actorId = options?.actorId ?? null;
    const sql = `
        SELECT user_id
        FROM messaging_service.conversation_participants
        WHERE conversation_id = $1 AND is_active = TRUE
        `;
    const res = actorId
        ? await runInActorTransaction(actorId, db, (client) => client.query(sql, [cid]))
        : await db.query(sql, [cid]);
    return res.rows.map((row) => normalizeUuid(row.user_id));
}

/**
 * List normalized UUIDs of distinct active users who share at least one active conversation with userId.
 */
export async function listConversationPeerIds(userId, db = getDbPool()) {
    const uid = requireUuid(userId, "userId");
    const res = await runInActorTransaction(uid, db, (client) => client.query(
        `
        SELECT DISTINCT cp2.user_id
        FROM messaging_service.conversation_participants cp1
        INNER JOIN messaging_service.conversation_participants cp2
            ON cp2.conversation_id = cp1.conversation_id
        WHERE cp1.user_id = $1
          AND cp1.is_active = TRUE
          AND cp2.is_active = TRUE
          AND cp2.user_id <> $1
        `,
        [uid]
    ));
    return res.rows.map((row) => normalizeUuid(row.user_id));
}
