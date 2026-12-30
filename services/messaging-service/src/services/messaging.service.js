import * as defaultAuthClient from "../grpc/auth.client.js";
import * as defaultGroupClient from "../grpc/group.client.js";
import * as defaultConvRepo from "../repositories/conversation.repository.js";
import * as defaultMsgRepo from "../repositories/message.repository.js";
import * as defaultReceiptRepo from "../repositories/receipt.repository.js";
import { AppError, isValidUuid, normalizeUuid, requireUuid } from "../utils/errors.js";

/**
 * Create business service layer enforcing participant, group membership, ownership, and role checks.
 */
export function createMessagingService(deps = {}) {
    const authClient = deps.authClient ?? defaultAuthClient;
    const groupClient = deps.groupClient ?? defaultGroupClient;
    const convRepo = deps.conversationRepository ?? defaultConvRepo;
    const msgRepo = deps.messageRepository ?? defaultMsgRepo;
    const receiptRepo = deps.receiptRepository ?? defaultReceiptRepo;
    const db = deps.db;

    async function assertConversationAccess({ conversationId, userId, token, requestId }) {
        const cid = requireUuid(conversationId, "conversationId");
        const uid = requireUuid(userId, "userId");

        const conversation = await convRepo.getConversationById(cid, db, { actorId: uid });
        if (!conversation) {
            throw new AppError(404, "CONVERSATION_NOT_FOUND", "Conversation not found");
        }

        if (conversation.type === "direct") {
            const view = await convRepo.getConversationForParticipant(
                { conversationId: cid, userId: uid },
                db
            );
            if (!view) {
                throw new AppError(403, "FORBIDDEN_PARTICIPANT", "You are not a participant in this conversation");
            }
            return { conversation: view, participantRole: view.participant_role || "member" };
        }

        // Group conversations require live active membership from Group Service
        const membership = await groupClient.checkMembership(conversation.group_id, uid, token, {
            requestId
        });
        if (membership?.is_member !== true) {
            await convRepo.deactivateParticipant({ conversationId: cid, userId: uid }, db).catch(() => {});
            throw new AppError(403, "FORBIDDEN_GROUP_ACCESS", "You are not an active member of this group");
        }

        const role = String(membership.role || "").toUpperCase() === "OWNER" ? "owner" : "member";
        await convRepo.upsertParticipant({ conversationId: cid, userId: uid, role, actorId: uid }, db);
        const view = await convRepo.getConversationForParticipant({ conversationId: cid, userId: uid }, db);

        return { conversation: view ?? conversation, participantRole: role };
    }

    return {
        async createOrGetDirectConversation({ userId, recipientUserId, requestId }) {
            const uid = requireUuid(userId, "userId");
            const rid = requireUuid(recipientUserId, "recipientUserId");

            if (uid === rid) {
                throw new AppError(400, "INVALID_DIRECT_RECIPIENT", "Cannot open a direct conversation with yourself");
            }

            const targetStatus = await authClient.checkUserStatus(rid, { requestId });
            if (!targetStatus?.exists || !targetStatus?.active) {
                throw new AppError(404, "RECIPIENT_UNAVAILABLE", "Recipient user was not found or is inactive");
            }

            return convRepo.createOrGetDirectConversation({ userAId: uid, userBId: rid }, db);
        },

        async createOrGetGroupConversation({ groupId, title = null, avatarUrl = null, userId, token, requestId }) {
            const gid = requireUuid(groupId, "groupId");
            const uid = requireUuid(userId, "userId");

            const membership = await groupClient.checkMembership(gid, uid, token, { requestId });
            if (membership?.is_member !== true) {
                throw new AppError(403, "FORBIDDEN_GROUP_ACCESS", "Only active group members can open group conversations");
            }

            const role = String(membership.role || "").toUpperCase() === "OWNER" ? "owner" : "member";
            let conversation;
            let created;
            if (typeof convRepo.syncVerifiedGroupConversation === "function") {
                try {
                    ({ conversation, created } = await convRepo.syncVerifiedGroupConversation(
                        { groupId: gid, title, avatarUrl, userId: uid, role },
                        db
                    ));
                } catch (err) {
                    if (err?.code !== "42883") {
                        throw err;
                    }
                    ({ conversation, created } = await convRepo.createOrGetGroupConversation(
                        {
                            groupId: gid,
                            title,
                            avatarUrl,
                            createdBy: uid,
                            participantIds: [uid]
                        },
                        db
                    ));
                    await convRepo.upsertParticipant({ conversationId: conversation.id, userId: uid, role }, db);
                }
            } else {
                ({ conversation, created } = await convRepo.createOrGetGroupConversation(
                    {
                        groupId: gid,
                        title,
                        avatarUrl,
                        createdBy: uid,
                        participantIds: [uid]
                    },
                    db
                ));
                await convRepo.upsertParticipant({ conversationId: conversation.id, userId: uid, role }, db);
            }

            const enriched = await convRepo.getConversationForParticipant(
                { conversationId: conversation.id, userId: uid },
                db
            );

            return { conversation: enriched ?? conversation, created };
        },

        async listUserConversations({ userId, filter, cursorUpdatedAt, cursorId, limit }) {
            return convRepo.listUserConversations(
                { userId, filter, cursorUpdatedAt, cursorId, limit },
                db
            );
        },

        async getConversation({ conversationId, userId, token, requestId }) {
            const { conversation } = await assertConversationAccess({
                conversationId,
                userId,
                token,
                requestId
            });
            return conversation;
        },

        async addParticipant({ conversationId, targetUserId, actorId, token, requestId }) {
            const tid = requireUuid(targetUserId, "userId");
            const { conversation, participantRole } = await assertConversationAccess({
                conversationId,
                userId: actorId,
                token,
                requestId
            });

            if (conversation.type !== "group") {
                throw new AppError(400, "INVALID_CONVERSATION_TYPE", "Participants cannot be added to direct conversations");
            }

            if (participantRole !== "owner") {
                throw new AppError(403, "FORBIDDEN_ROLE", "Only group owners can add conversation participants");
            }

            const status = await authClient.checkUserStatus(tid, { requestId });
            if (!status?.exists || !status?.active) {
                throw new AppError(404, "USER_UNAVAILABLE", "Target user was not found or is inactive");
            }

            const targetMembership = await groupClient.checkMembership(conversation.group_id, tid, token, {
                requestId
            });
            if (targetMembership?.is_member !== true) {
                throw new AppError(403, "FORBIDDEN_GROUP_ACCESS", "Target user is not a member of this group");
            }

            const role = String(targetMembership.role || "").toUpperCase() === "OWNER" ? "owner" : "member";
            return convRepo.upsertParticipant({ conversationId: conversation.id, userId: tid, role, actorId }, db);
        },

        async removeParticipant({ conversationId, targetUserId, actorId, token, requestId }) {
            const tid = requireUuid(targetUserId, "userId");
            const aid = requireUuid(actorId, "actorId");
            const { conversation, participantRole } = await assertConversationAccess({
                conversationId,
                userId: aid,
                token,
                requestId
            });

            if (conversation.type !== "group") {
                throw new AppError(400, "INVALID_CONVERSATION_TYPE", "Direct conversation participants cannot be removed");
            }

            if (tid !== aid && participantRole !== "owner") {
                throw new AppError(403, "FORBIDDEN_ROLE", "Only group owners can remove other participants");
            }

            const removed = await convRepo.deactivateParticipant(
                { conversationId: conversation.id, userId: tid, actorId: aid },
                db
            );
            if (!removed) {
                throw new AppError(404, "PARTICIPANT_NOT_FOUND", "Participant is not active in this conversation");
            }
            return removed;
        },

        async updateConversationState({ conversationId, userId, token, pinned, archived, mutedUntil, requestId }) {
            await assertConversationAccess({ conversationId, userId, token, requestId });
            return convRepo.updateUserConversationState(
                { conversationId, userId, pinned, archived, mutedUntil },
                db
            );
        },

        async sendMessage({
            conversationId,
            senderId,
            token,
            clientMsgId,
            type = "text",
            body = null,
            mediaId = null,
            mediaMetadata = null,
            locationPayload = null,
            replyToMessageId = null,
            requestId
        }) {
            const sid = requireUuid(senderId, "senderId");
            await assertConversationAccess({ conversationId, userId: sid, token, requestId });

            return msgRepo.sendMessage(
                {
                    conversationId,
                    senderId: sid,
                    clientMsgId,
                    type,
                    body,
                    mediaId,
                    mediaMetadata,
                    locationPayload,
                    replyToMessageId
                },
                db
            );
        },

        async listMessages({ conversationId, userId, token, beforeSeq, afterSeq, limit, requestId }) {
            await assertConversationAccess({ conversationId, userId, token, requestId });
            return msgRepo.listMessages({ conversationId, userId, beforeSeq, afterSeq, limit }, db);
        },

        async editMessage({ messageId, senderId, token, body, requestId }) {
            const mid = requireUuid(messageId, "messageId");
            const sid = requireUuid(senderId, "senderId");
            const msg = await msgRepo.getMessageById(mid, db, { actorId: sid });
            if (!msg) {
                throw new AppError(404, "MESSAGE_NOT_FOUND", "Message not found");
            }
            await assertConversationAccess({
                conversationId: msg.conversationId,
                userId: sid,
                token,
                requestId
            });
            return msgRepo.editMessage({ messageId: mid, senderId: sid, body }, db);
        },

        async deleteMessage({ messageId, actorId, token, requestId }) {
            const mid = requireUuid(messageId, "messageId");
            const aid = requireUuid(actorId, "actorId");
            const msg = await msgRepo.getMessageById(mid, db, { actorId: aid });
            if (!msg) {
                throw new AppError(404, "MESSAGE_NOT_FOUND", "Message not found");
            }

            const { conversation, participantRole } = await assertConversationAccess({
                conversationId: msg.conversationId,
                userId: aid,
                token,
                requestId
            });

            const allowAnySender = conversation.type === "group" && participantRole === "owner";
            return msgRepo.softDeleteMessage({ messageId: mid, actorId: aid, allowAnySender }, db);
        },

        async markMessageDelivered({ messageId, userId, token, requestId }) {
            const mid = requireUuid(messageId, "messageId");
            const uid = requireUuid(userId, "userId");
            const msg = await msgRepo.getMessageById(mid, db, { actorId: uid });
            if (!msg) {
                throw new AppError(404, "MESSAGE_NOT_FOUND", "Message not found");
            }
            await assertConversationAccess({
                conversationId: msg.conversationId,
                userId: uid,
                token,
                requestId
            });
            return receiptRepo.markDelivered(
                { conversationId: msg.conversationId, userId: uid, upToSeq: msg.seq },
                db
            );
        },

        async markMessageRead({ messageId, userId, token, requestId }) {
            const mid = requireUuid(messageId, "messageId");
            const uid = requireUuid(userId, "userId");
            const msg = await msgRepo.getMessageById(mid, db, { actorId: uid });
            if (!msg) {
                throw new AppError(404, "MESSAGE_NOT_FOUND", "Message not found");
            }
            await assertConversationAccess({
                conversationId: msg.conversationId,
                userId: uid,
                token,
                requestId
            });
            return receiptRepo.markRead(
                { conversationId: msg.conversationId, userId: uid, upToSeq: msg.seq },
                db
            );
        },

        async getReadWatermarks({ conversationId, userId, token, requestId }) {
            await assertConversationAccess({ conversationId, userId, token, requestId });
            return receiptRepo.getConversationReadWatermarks({ conversationId, userId }, db);
        },

        async markConversationDelivered({ conversationId, userId, token, upToSeq, requestId }) {
            await assertConversationAccess({ conversationId, userId, token, requestId });
            return receiptRepo.markDelivered({ conversationId, userId, upToSeq }, db);
        },

        async markConversationRead({ conversationId, userId, token, upToSeq, requestId }) {
            await assertConversationAccess({ conversationId, userId, token, requestId });
            return receiptRepo.markRead({ conversationId, userId, upToSeq }, db);
        },

        async verifyConversationAccess({ conversationId, userId, token, requestId }) {
            return assertConversationAccess({ conversationId, userId, token, requestId });
        },

        async listActiveParticipantIds({ conversationId, actorId = null }) {
            return convRepo.listActiveParticipantIds(conversationId, db, { actorId });
        },

        async listConversationPeerIds({ userId }) {
            return convRepo.listConversationPeerIds(userId, db);
        }
    };
}

export const messagingService = createMessagingService();
