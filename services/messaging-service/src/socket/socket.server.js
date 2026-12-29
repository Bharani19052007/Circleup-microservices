import { randomUUID } from "node:crypto";
import { Server } from "socket.io";

import { parseAllowedOrigins } from "../app.js";
import {
    decodeJwtExpiryMs,
    extractAuthToken,
    verifyUserTokenAndStatus
} from "../middleware/auth.middleware.js";
import { messagingService as defaultMessagingService } from "../services/messaging.service.js";
import { AppError, isValidUuid, normalizeUuid, requireUuid } from "../utils/errors.js";
import { createPresenceTracker } from "./presence.js";
import { createSocketRateLimiter } from "./rateLimit.js";
import { createTypingTracker } from "./typing.js";

export const userRoom = (userId) => `user:${normalizeUuid(userId)}`;
export const conversationRoom = (conversationId) => `conv:${normalizeUuid(conversationId)}`;

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

const safeAck = (ack, payload) => {
    if (typeof ack === "function") {
        ack(payload);
    }
};

const formatSocketError = (error, requestId) => {
    if (error instanceof AppError) {
        return {
            code: error.code,
            statusCode: error.statusCode,
            message: error.message,
            requestId
        };
    }

    return {
        code: "INTERNAL_ERROR",
        statusCode: 500,
        message: "Internal server error",
        requestId
    };
};

const logSocketEvent = ({ level = "info", event, requestId, userId = null, conversationId = null, statusCode = 200, code = null }) => {
    console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        service: "messaging-service",
        transport: "ws",
        requestId,
        event,
        userId,
        conversationId,
        statusCode,
        ...(code ? { code } : {})
    }));
};

/**
 * Attach authenticated, authorized Socket.IO server to an existing HTTP server.
 */
export function createMessagingSocketServer(httpServer, deps = {}) {
    const service = deps.messagingService ?? defaultMessagingService;
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();
    const maxSocketsPerUser = Number(deps.maxSocketsPerUser ?? process.env.SOCKET_MAX_CONNECTIONS_PER_USER ?? 20);
    const verifyToken = deps.verifyToken;
    const checkUserStatus = deps.checkUserStatus;

    const rateLimiter = deps.rateLimiter ?? createSocketRateLimiter(deps.rateLimitOptions);
    const presenceTracker = deps.presenceTracker ?? createPresenceTracker({
        offlineGraceMs: deps.presenceOfflineGraceMs ?? Number(process.env.PRESENCE_OFFLINE_GRACE_MS ?? 5000),
        getPresencePrivacy: deps.getPresencePrivacy
    });
    const typingTracker = deps.typingTracker ?? createTypingTracker({
        expireMs: deps.typingExpireMs ?? Number(process.env.TYPING_EXPIRE_MS ?? 5000),
        minEmitIntervalMs: deps.typingMinEmitIntervalMs ?? 1000
    });

    const io = new Server(httpServer, {
        cors: {
            origin: (origin, callback) => {
                if (!origin || allowedOrigins.includes(origin)) {
                    return callback(null, true);
                }
                return callback(new Error("CORS origin not allowed"));
            },
            credentials: true
        },
        pingInterval: Number(deps.pingInterval ?? process.env.SOCKET_PING_INTERVAL_MS ?? 25_000),
        pingTimeout: Number(deps.pingTimeout ?? process.env.SOCKET_PING_TIMEOUT_MS ?? 20_000),
        connectTimeout: Number(deps.connectTimeout ?? process.env.SOCKET_CONNECT_TIMEOUT_MS ?? 10_000),
        maxHttpBufferSize: Number(deps.maxHttpBufferSize ?? process.env.SOCKET_MAX_HTTP_BUFFER_SIZE ?? 16_384)
    });

    // Reject arbitrary or unauthorized clients during WebSocket handshake.
    io.use(async (socket, next) => {
        const requestId = randomUUID();
        try {
            const rawToken =
                socket.handshake?.auth?.token ??
                socket.handshake?.headers?.authorization ??
                null;
            const token = extractAuthToken(rawToken);
            if (!token) {
                const err = new Error("Access token is required");
                err.data = { code: "TOKEN_REQUIRED", statusCode: 401, requestId };
                return next(err);
            }

            const verified = await verifyUserTokenAndStatus(token, {
                verifyToken,
                checkUserStatus,
                requestId
            });

            if (presenceTracker.getConnectionCount(verified.user.id) >= maxSocketsPerUser) {
                const err = new Error("Maximum concurrent connections reached");
                err.data = { code: "TOO_MANY_CONNECTIONS", statusCode: 429, requestId };
                return next(err);
            }

            socket.data.user = verified.user;
            socket.data.token = verified.token;
            socket.data.joinedConversations = new Set();
            socket.data.typingConversations = new Set();
            socket.data.handshakeRequestId = requestId;
            return next();
        } catch (error) {
            const formatted = formatSocketError(error, requestId);
            logSocketEvent({
                level: "warn",
                event: "handshake_rejected",
                requestId,
                statusCode: formatted.statusCode,
                code: formatted.code
            });
            const err = new Error(formatted.message);
            err.data = formatted;
            return next(err);
        }
    });

    const emitPresenceToAuthorizedPeers = async (userId, eventName, payload) => {
        try {
            const peerIds = await service.listConversationPeerIds({ userId });
            if (peerIds.length === 0) {
                return;
            }
            const peerRooms = peerIds.map(userRoom);
            io.to(peerRooms).emit(eventName, payload);
            io.to(peerRooms).emit("presence:update", payload);
        } catch {
            // Presence is best-effort; never crash socket lifecycle
        }
    };

    const armExpiryTimer = (socket) => {
        if (socket.data.expiryTimer) {
            clearTimeout(socket.data.expiryTimer);
            socket.data.expiryTimer = null;
        }
        const expMs = decodeJwtExpiryMs(socket.data.token);
        if (!expMs) {
            return;
        }
        const delayMs = expMs - Date.now();
        if (delayMs <= 0) {
            socket.emit("auth:expired", { code: "TOKEN_EXPIRED", message: "Session expired" });
            socket.disconnect(true);
            return;
        }
        // Cap setTimeout at 2^31 - 1 (~24.8 days)
        const boundedDelay = Math.min(delayMs, 2_147_483_647);
        const timer = setTimeout(async () => {
            if (!socket.connected) {
                return;
            }
            try {
                await verifyUserTokenAndStatus(socket.data.token, {
                    verifyToken,
                    checkUserStatus,
                    requestId: randomUUID()
                });
                armExpiryTimer(socket);
            } catch {
                socket.emit("auth:expired", { code: "TOKEN_EXPIRED", message: "Session expired" });
                socket.disconnect(true);
            }
        }, boundedDelay);
        if (typeof timer.unref === "function") {
            timer.unref();
        }
        socket.data.expiryTimer = timer;
    };

    const assertSocketTokenNotLocallyExpired = (socket) => {
        const expMs = decodeJwtExpiryMs(socket.data.token);
        if (expMs !== null && expMs <= Date.now()) {
            socket.emit("auth:expired", { code: "TOKEN_EXPIRED", message: "Session expired" });
            socket.disconnect(true);
            throw new AppError(401, "TOKEN_EXPIRED", "Session expired");
        }
    };

    const enforceRateLimit = (userId, bucket) => {
        const res = rateLimiter.consume(userId, bucket);
        if (!res.allowed) {
            throw new AppError(
                429,
                "RATE_LIMITED",
                `Rate limit exceeded for ${bucket}; retry in ${res.retryAfterSeconds}s`
            );
        }
    };

    const emitAuthExpiredIfUnauthorized = (socket, formatted) => {
        if (formatted?.statusCode === 401 && formatted.code !== "TOKEN_EXPIRED") {
            socket.emit("auth:expired", {
                code: formatted.code,
                message: formatted.message
            });
        }
    };

    const evictIfForbidden = (socket, cid, error) => {
        if (cid && error instanceof AppError && (error.code === "FORBIDDEN_PARTICIPANT" || error.code === "FORBIDDEN_GROUP_ACCESS")) {
            socket.leave(conversationRoom(cid));
            socket.data.joinedConversations?.delete(cid);
            socket.data.typingConversations?.delete(cid);
        }
    };

    io.on("connection", (socket) => {
        const userId = socket.data.user.id;
        socket.join(userRoom(userId));
        armExpiryTimer(socket);

        const presenceState = presenceTracker.trackConnect({ userId, socketId: socket.id });
        if (presenceState.transitionedOnline) {
            void emitPresenceToAuthorizedPeers(
                userId,
                "presence:online",
                presenceTracker.getPresencePayload(userId, "online")
            );
        }

        logSocketEvent({
            event: "connection",
            requestId: socket.data.handshakeRequestId,
            userId
        });

        socket.on("auth:refresh", async (payload, ack) => {
            const requestId = randomUUID();
            try {
                enforceRateLimit(userId, "auth:refresh");
                const rawToken = isPlainObject(payload) ? payload.token : null;
                const token = extractAuthToken(rawToken);
                if (!token) {
                    throw new AppError(401, "TOKEN_REQUIRED", "Access token is required");
                }

                const verified = await verifyUserTokenAndStatus(token, {
                    verifyToken,
                    checkUserStatus,
                    requestId
                });
                if (verified.user.id !== userId) {
                    throw new AppError(403, "IDENTITY_MISMATCH", "Refreshed token user mismatch");
                }

                socket.data.token = verified.token;
                armExpiryTimer(socket);
                safeAck(ack, { ok: true });
            } catch (error) {
                const formatted = formatSocketError(error, requestId);
                safeAck(ack, { ok: false, error: formatted });
                if (formatted.statusCode === 401 || formatted.statusCode === 403) {
                    socket.emit("auth:expired", formatted);
                    socket.disconnect(true);
                }
            }
        });

        socket.on("conversation:join", async (payload, ack) => {
            const requestId = randomUUID();
            let cid = null;
            try {
                assertSocketTokenNotLocallyExpired(socket);
                enforceRateLimit(userId, "conversation:join");
                if (!isPlainObject(payload)) {
                    throw new AppError(400, "INVALID_ARGUMENT", "Invalid conversation:join payload");
                }
                cid = requireUuid(payload.conversationId, "conversationId");

                const conv = await service.getConversation({
                    conversationId: cid,
                    userId,
                    token: socket.data.token,
                    requestId
                });

                await socket.join(conversationRoom(cid));
                socket.data.joinedConversations.add(cid);

                const participantIds = await service.listActiveParticipantIds({ conversationId: cid });
                const onlineUserIds = presenceTracker.getOnlineUserIds(participantIds);

                logSocketEvent({
                    event: "conversation:join",
                    requestId,
                    userId,
                    conversationId: cid
                });

                safeAck(ack, {
                    ok: true,
                    data: {
                        conversationId: cid,
                        lastMessageSeq: Number(conv.last_message_seq || 0),
                        onlineUserIds
                    }
                });
            } catch (error) {
                evictIfForbidden(socket, cid, error);
                const formatted = formatSocketError(error, requestId);
                emitAuthExpiredIfUnauthorized(socket, formatted);
                logSocketEvent({
                    level: "warn",
                    event: "conversation:join",
                    requestId,
                    userId,
                    statusCode: formatted.statusCode,
                    code: formatted.code
                });
                safeAck(ack, { ok: false, error: formatted });
            }
        });

        socket.on("conversation:leave", async (payload, ack) => {
            const requestId = randomUUID();
            try {
                if (!isPlainObject(payload)) {
                    throw new AppError(400, "INVALID_ARGUMENT", "Invalid conversation:leave payload");
                }
                const cid = requireUuid(payload.conversationId, "conversationId");
                const wasTyping = typingTracker.stop({ conversationId: cid, userId });
                socket.data.typingConversations.delete(cid);
                if (wasTyping) {
                    socket.to(conversationRoom(cid)).emit("typing:update", {
                        conversationId: cid,
                        userId,
                        isTyping: false
                    });
                }

                await socket.leave(conversationRoom(cid));
                socket.data.joinedConversations.delete(cid);

                safeAck(ack, { ok: true, data: { conversationId: cid } });
            } catch (error) {
                safeAck(ack, { ok: false, error: formatSocketError(error, requestId) });
            }
        });

        socket.on("message:send", async (payload, ack) => {
            const requestId = randomUUID();
            let cid = null;
            let clientMsgId = null;

            try {
                assertSocketTokenNotLocallyExpired(socket);
                enforceRateLimit(userId, "message:send");

                if (!isPlainObject(payload)) {
                    throw new AppError(400, "INVALID_ARGUMENT", "Message payload must be an object");
                }

                const suppliedSender = payload.senderId ?? payload.sender_id;
                if (suppliedSender !== undefined) {
                    if (!isValidUuid(suppliedSender) || normalizeUuid(suppliedSender) !== userId) {
                        throw new AppError(403, "SENDER_IDENTITY_MISMATCH", "Sender identity must match authenticated user");
                    }
                }

                cid = requireUuid(payload.conversationId, "conversationId");
                const rawClientMsgId = payload.clientMsgId ?? payload.client_msg_id;
                clientMsgId = rawClientMsgId !== undefined
                    ? requireUuid(rawClientMsgId, "clientMsgId")
                    : randomUUID();

                const result = await service.sendMessage({
                    conversationId: cid,
                    senderId: userId,
                    token: socket.data.token,
                    clientMsgId,
                    type: payload.type,
                    body: payload.body,
                    mediaId: payload.mediaId,
                    mediaMetadata: payload.mediaMetadata,
                    locationPayload: payload.locationPayload,
                    replyToMessageId: payload.replyToMessageId,
                    requestId
                });

                // Clear active typing indicator once message commits
                socket.data.typingConversations.delete(cid);
                if (typingTracker.stop({ conversationId: cid, userId })) {
                    socket.to(conversationRoom(cid)).emit("typing:update", {
                        conversationId: cid,
                        userId,
                        isTyping: false
                    });
                }

                socket.emit("message:ack", {
                    clientMsgId: result.message.clientMsgId,
                    duplicate: result.duplicate,
                    message: result.message,
                    requestId
                });

                if (!result.duplicate) {
                    const participantIds = await service.listActiveParticipantIds({ conversationId: cid });
                    const targets = [conversationRoom(cid), ...participantIds.map(userRoom)];
                    io.to(targets).emit("message:new", {
                        conversationId: cid,
                        message: result.message
                    });
                }

                logSocketEvent({
                    event: "message:send",
                    requestId,
                    userId,
                    conversationId: cid
                });

                safeAck(ack, {
                    ok: true,
                    duplicate: result.duplicate,
                    data: result.message
                });
            } catch (error) {
                evictIfForbidden(socket, cid, error);
                const formatted = formatSocketError(error, requestId);
                emitAuthExpiredIfUnauthorized(socket, formatted);
                logSocketEvent({
                    level: "warn",
                    event: "message:send",
                    requestId,
                    userId,
                    conversationId: cid,
                    statusCode: formatted.statusCode,
                    code: formatted.statusCode === 500 && error?.code ? `${formatted.code}:${error.code}` : formatted.code
                });
                socket.emit("message:error", {
                    conversationId: cid,
                    clientMsgId,
                    ...formatted
                });
                safeAck(ack, { ok: false, error: formatted });
            }
        });

        const handleReceipt = async (kind, payload, ack) => {
            const requestId = randomUUID();
            let cid = null;
            try {
                assertSocketTokenNotLocallyExpired(socket);
                enforceRateLimit(userId, "receipt");
                if (!isPlainObject(payload)) {
                    throw new AppError(400, "INVALID_ARGUMENT", "Receipt payload must be an object");
                }

                let result;
                if (payload.messageId !== undefined) {
                    result = kind === "delivered"
                        ? await service.markMessageDelivered({
                              messageId: payload.messageId,
                              userId,
                              token: socket.data.token,
                              requestId
                          })
                        : await service.markMessageRead({
                              messageId: payload.messageId,
                              userId,
                              token: socket.data.token,
                              requestId
                          });
                    cid = result?.conversationId ?? null;
                } else {
                    cid = requireUuid(payload.conversationId, "conversationId");
                    result = kind === "delivered"
                        ? await service.markConversationDelivered({
                              conversationId: cid,
                              userId,
                              token: socket.data.token,
                              upToSeq: payload.upToSeq,
                              requestId
                          })
                        : await service.markConversationRead({
                              conversationId: cid,
                              userId,
                              token: socket.data.token,
                              upToSeq: payload.upToSeq,
                              requestId
                          });
                }

                const participantIds = await service.listActiveParticipantIds({
                    conversationId: result.conversationId
                });
                const targets = [
                    conversationRoom(result.conversationId),
                    ...participantIds.map(userRoom)
                ];
                io.to(targets).emit("receipt:updated", {
                    type: kind,
                    ...result
                });

                logSocketEvent({
                    event: `message:${kind}`,
                    requestId,
                    userId,
                    conversationId: result.conversationId
                });

                safeAck(ack, { ok: true, data: result });
            } catch (error) {
                evictIfForbidden(socket, cid, error);
                const formatted = formatSocketError(error, requestId);
                emitAuthExpiredIfUnauthorized(socket, formatted);
                safeAck(ack, { ok: false, error: formatted });
            }
        };

        socket.on("message:delivered", (payload, ack) => handleReceipt("delivered", payload, ack));
        socket.on("message:read", (payload, ack) => handleReceipt("read", payload, ack));

        socket.on("typing:start", async (payload, ack) => {
            const requestId = randomUUID();
            let cid = null;
            try {
                assertSocketTokenNotLocallyExpired(socket);
                enforceRateLimit(userId, "typing");
                if (!isPlainObject(payload)) {
                    throw new AppError(400, "INVALID_ARGUMENT", "Typing payload must be an object");
                }
                cid = requireUuid(payload.conversationId, "conversationId");

                await service.verifyConversationAccess({
                    conversationId: cid,
                    userId,
                    token: socket.data.token,
                    requestId
                });

                socket.data.typingConversations.add(cid);
                const { shouldEmit } = typingTracker.start({
                    conversationId: cid,
                    userId,
                    onExpire: ({ conversationId, userId: uid }) => {
                        socket.data.typingConversations.delete(conversationId);
                        io.to(conversationRoom(conversationId)).emit("typing:update", {
                            conversationId,
                            userId: uid,
                            isTyping: false
                        });
                    }
                });

                if (shouldEmit) {
                    socket.to(conversationRoom(cid)).emit("typing:update", {
                        conversationId: cid,
                        userId,
                        isTyping: true
                    });
                }

                safeAck(ack, { ok: true });
            } catch (error) {
                evictIfForbidden(socket, cid, error);
                safeAck(ack, { ok: false, error: formatSocketError(error, requestId) });
            }
        });

        socket.on("typing:stop", async (payload, ack) => {
            const requestId = randomUUID();
            let cid = null;
            try {
                assertSocketTokenNotLocallyExpired(socket);
                enforceRateLimit(userId, "typing");
                if (!isPlainObject(payload)) {
                    throw new AppError(400, "INVALID_ARGUMENT", "Typing payload must be an object");
                }
                cid = requireUuid(payload.conversationId, "conversationId");

                await service.verifyConversationAccess({
                    conversationId: cid,
                    userId,
                    token: socket.data.token,
                    requestId
                });

                socket.data.typingConversations.delete(cid);
                const stopped = typingTracker.stop({ conversationId: cid, userId });
                if (stopped) {
                    socket.to(conversationRoom(cid)).emit("typing:update", {
                        conversationId: cid,
                        userId,
                        isTyping: false
                    });
                }

                safeAck(ack, { ok: true });
            } catch (error) {
                evictIfForbidden(socket, cid, error);
                safeAck(ack, { ok: false, error: formatSocketError(error, requestId) });
            }
        });

        socket.on("conversation:sync", async (payload, ack) => {
            const requestId = randomUUID();
            let cid = null;
            try {
                assertSocketTokenNotLocallyExpired(socket);
                enforceRateLimit(userId, "conversation:sync");
                if (!isPlainObject(payload)) {
                    throw new AppError(400, "INVALID_ARGUMENT", "Sync payload must be an object");
                }

                if (Array.isArray(payload.cursors)) {
                    if (payload.cursors.length > 50) {
                        throw new AppError(400, "INVALID_ARGUMENT", "Cannot sync more than 50 conversations at once");
                    }
                    const synced = [];
                    for (const item of payload.cursors) {
                        cid = requireUuid(item?.conversationId, "conversationId");
                        const afterSeq = item?.afterSeq ?? item?.lastSeenSeq ?? 0;
                        const page = await service.listMessages({
                            conversationId: cid,
                            userId,
                            token: socket.data.token,
                            afterSeq,
                            limit: item?.limit,
                            requestId
                        });
                        synced.push({
                            conversationId: cid,
                            ...page
                        });
                    }
                    return safeAck(ack, { ok: true, data: { synced } });
                }

                cid = requireUuid(payload.conversationId, "conversationId");
                const afterSeq = payload.afterSeq ?? payload.lastSeenSeq ?? 0;
                const page = await service.listMessages({
                    conversationId: cid,
                    userId,
                    token: socket.data.token,
                    afterSeq,
                    limit: payload.limit,
                    requestId
                });

                logSocketEvent({
                    event: "conversation:sync",
                    requestId,
                    userId,
                    conversationId: cid
                });

                return safeAck(ack, {
                    ok: true,
                    data: {
                        conversationId: cid,
                        ...page
                    }
                });
            } catch (error) {
                evictIfForbidden(socket, cid, error);
                const formatted = formatSocketError(error, requestId);
                emitAuthExpiredIfUnauthorized(socket, formatted);
                return safeAck(ack, { ok: false, error: formatted });
            }
        });

        socket.on("disconnect", () => {
            if (socket.data.expiryTimer) {
                clearTimeout(socket.data.expiryTimer);
                socket.data.expiryTimer = null;
            }

            const disconnectConversations = new Set([
                ...(socket.data.joinedConversations || []),
                ...(socket.data.typingConversations || [])
            ]);

            typingTracker.clearUserConversations({
                userId,
                conversationIds: disconnectConversations,
                onStopped: ({ conversationId, userId: uid }) => {
                    io.to(conversationRoom(conversationId)).emit("typing:update", {
                        conversationId,
                        userId: uid,
                        isTyping: false
                    });
                }
            });

            presenceTracker.trackDisconnect({
                userId,
                socketId: socket.id,
                onOffline: async (offlinePayload) => {
                    await emitPresenceToAuthorizedPeers(userId, "presence:offline", offlinePayload);
                }
            });

            logSocketEvent({
                event: "disconnect",
                requestId: socket.data.handshakeRequestId,
                userId
            });
        });
    });

    const closeSocketServer = async () => {
        presenceTracker.clearAllTimers();
        typingTracker.clearAllTimers();
        io.disconnectSockets(true);
        await Promise.race([
            new Promise((resolve) => {
                io.close(() => resolve());
            }),
            new Promise((resolve) => setTimeout(resolve, 3000))
        ]);
        if (typeof httpServer.closeAllConnections === "function") {
            httpServer.closeAllConnections();
        }
    };

    return {
        io,
        presenceTracker,
        typingTracker,
        rateLimiter,
        closeSocketServer
    };
}
