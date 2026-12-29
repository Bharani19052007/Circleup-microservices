import { messagingService as defaultService } from "../services/messaging.service.js";
import { AppError, isValidUuid } from "../utils/errors.js";

const isPlainObject = (val) => Boolean(val) && typeof val === "object" && !Array.isArray(val);

export function createConversationControllers(service = defaultService) {
    return {
        async createDirect(req, res, next) {
            try {
                if (!isPlainObject(req.body)) {
                    throw new AppError(400, "INVALID_BODY", "Request body is required");
                }
                const recipientUserId = req.body.recipientUserId ?? req.body.recipient_user_id;
                const result = await service.createOrGetDirectConversation({
                    userId: req.user.id,
                    recipientUserId,
                    requestId: req.requestId
                });
                return res.status(result.created ? 201 : 200).json({
                    success: true,
                    message: result.created ? "Direct conversation created" : "Direct conversation retrieved",
                    data: result.conversation
                });
            } catch (error) {
                return next(error);
            }
        },

        async createGroup(req, res, next) {
            try {
                const { groupId } = req.params;
                const { title, avatarUrl } = isPlainObject(req.body) ? req.body : {};
                const result = await service.createOrGetGroupConversation({
                    groupId,
                    title,
                    avatarUrl,
                    userId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(result.created ? 201 : 200).json({
                    success: true,
                    message: result.created ? "Group conversation created" : "Group conversation synced",
                    data: result.conversation
                });
            } catch (error) {
                return next(error);
            }
        },

        async listMine(req, res, next) {
            try {
                const { filter, cursorUpdatedAt, cursorId, limit } = req.query;
                const allowedFilters = new Set(["all", "unread", "archived", "direct", "group"]);
                const cleanFilter = filter ? String(filter).toLowerCase() : "all";
                if (!allowedFilters.has(cleanFilter)) {
                    throw new AppError(400, "INVALID_FILTER", "Invalid conversation filter");
                }
                if (cursorId && !isValidUuid(cursorId)) {
                    throw new AppError(400, "INVALID_CURSOR", "Invalid cursorId");
                }
                const result = await service.listUserConversations({
                    userId: req.user.id,
                    filter: cleanFilter,
                    cursorUpdatedAt: cursorUpdatedAt ? String(cursorUpdatedAt) : null,
                    cursorId: cursorId ? String(cursorId) : null,
                    limit
                });
                return res.status(200).json({
                    success: true,
                    data: result.conversations,
                    hasMore: result.hasMore,
                    nextCursor: result.nextCursor
                });
            } catch (error) {
                return next(error);
            }
        },

        async getOne(req, res, next) {
            try {
                const conversation = await service.getConversation({
                    conversationId: req.params.conversationId,
                    userId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    data: conversation
                });
            } catch (error) {
                return next(error);
            }
        },

        async updateState(req, res, next) {
            try {
                if (!isPlainObject(req.body)) {
                    throw new AppError(400, "INVALID_BODY", "Request body is required");
                }
                const { pinned, archived, mutedUntil } = req.body;
                if (pinned !== undefined && typeof pinned !== "boolean") {
                    throw new AppError(400, "INVALID_ARGUMENT", "pinned must be a boolean");
                }
                if (archived !== undefined && typeof archived !== "boolean") {
                    throw new AppError(400, "INVALID_ARGUMENT", "archived must be a boolean");
                }
                const state = await service.updateConversationState({
                    conversationId: req.params.conversationId,
                    userId: req.user.id,
                    token: req.token,
                    pinned,
                    archived,
                    mutedUntil,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    message: "Conversation state updated",
                    data: state
                });
            } catch (error) {
                return next(error);
            }
        },

        async addParticipant(req, res, next) {
            try {
                if (!isPlainObject(req.body)) {
                    throw new AppError(400, "INVALID_BODY", "Request body is required");
                }
                const targetUserId = req.body.userId ?? req.body.user_id;
                const participant = await service.addParticipant({
                    conversationId: req.params.conversationId,
                    targetUserId,
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    message: "Participant added",
                    data: participant
                });
            } catch (error) {
                return next(error);
            }
        },

        async removeParticipant(req, res, next) {
            try {
                const removed = await service.removeParticipant({
                    conversationId: req.params.conversationId,
                    targetUserId: req.params.userId,
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    message: "Participant removed",
                    data: removed
                });
            } catch (error) {
                return next(error);
            }
        }
    };
}
