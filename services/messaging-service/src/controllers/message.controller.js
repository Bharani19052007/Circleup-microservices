import { randomUUID } from "node:crypto";
import { messagingService as defaultService } from "../services/messaging.service.js";
import { AppError, isValidUuid, normalizeUuid } from "../utils/errors.js";

const isPlainObject = (val) => Boolean(val) && typeof val === "object" && !Array.isArray(val);

export function createMessageControllers(service = defaultService) {
    return {
        async listHistory(req, res, next) {
            try {
                const { beforeSeq, afterSeq, limit } = req.query;
                const result = await service.listMessages({
                    conversationId: req.params.conversationId,
                    userId: req.user.id,
                    token: req.token,
                    beforeSeq: beforeSeq !== undefined ? beforeSeq : null,
                    afterSeq: afterSeq !== undefined ? afterSeq : null,
                    limit,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    data: result.messages,
                    hasMore: result.hasMore,
                    nextCursorSeq: result.nextCursorSeq
                });
            } catch (error) {
                return next(error);
            }
        },

        async send(req, res, next) {
            try {
                if (!isPlainObject(req.body)) {
                    throw new AppError(400, "INVALID_BODY", "Request body is required");
                }

                // Never trust client-supplied sender IDs; reject explicit spoofing attempts.
                const suppliedSender = req.body.senderId ?? req.body.sender_id;
                if (suppliedSender !== undefined) {
                    if (!isValidUuid(suppliedSender) || normalizeUuid(suppliedSender) !== req.user.id) {
                        throw new AppError(403, "SENDER_IDENTITY_MISMATCH", "Sender identity must match authenticated user");
                    }
                }

                const clientMsgId = req.body.clientMsgId ?? req.body.client_msg_id ?? randomUUID();
                const { type, body, mediaId, mediaMetadata, locationPayload, replyToMessageId } = req.body;

                const result = await service.sendMessage({
                    conversationId: req.params.conversationId,
                    senderId: req.user.id,
                    token: req.token,
                    clientMsgId,
                    type,
                    body,
                    mediaId,
                    mediaMetadata,
                    locationPayload,
                    replyToMessageId,
                    requestId: req.requestId
                });

                return res.status(result.duplicate ? 200 : 201).json({
                    success: true,
                    duplicate: result.duplicate,
                    data: result.message
                });
            } catch (error) {
                return next(error);
            }
        },

        async edit(req, res, next) {
            try {
                if (!isPlainObject(req.body)) {
                    throw new AppError(400, "INVALID_BODY", "Request body is required");
                }
                const message = await service.editMessage({
                    messageId: req.params.messageId,
                    senderId: req.user.id,
                    token: req.token,
                    body: req.body.body,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    message: "Message updated",
                    data: message
                });
            } catch (error) {
                return next(error);
            }
        },

        async softDelete(req, res, next) {
            try {
                const deleted = await service.deleteMessage({
                    messageId: req.params.messageId,
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    message: "Message deleted",
                    data: deleted
                });
            } catch (error) {
                return next(error);
            }
        },

        async markDelivered(req, res, next) {
            try {
                const result = await service.markMessageDelivered({
                    messageId: req.params.messageId,
                    userId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    data: result
                });
            } catch (error) {
                return next(error);
            }
        },

        async markRead(req, res, next) {
            try {
                const result = await service.markMessageRead({
                    messageId: req.params.messageId,
                    userId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    data: result
                });
            } catch (error) {
                return next(error);
            }
        },

        async getWatermarks(req, res, next) {
            try {
                const watermarks = await service.getReadWatermarks({
                    conversationId: req.params.conversationId,
                    userId: req.user.id,
                    token: req.token,
                    requestId: req.requestId
                });
                return res.status(200).json({
                    success: true,
                    data: watermarks
                });
            } catch (error) {
                return next(error);
            }
        }
    };
}
