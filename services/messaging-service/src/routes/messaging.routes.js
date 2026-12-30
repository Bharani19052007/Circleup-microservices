import { Router } from "express";
import { authenticateUser as defaultAuthenticateUser, createAuthenticateUser } from "../middleware/auth.middleware.js";
import { createConversationControllers } from "../controllers/conversation.controller.js";
import { createMessageControllers } from "../controllers/message.controller.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { createRedisHttpRateLimiter } from "../socket/redisRateLimit.js";
import { messagingService as defaultMessagingService } from "../services/messaging.service.js";

export function createMessagingRouter(deps = {}) {
    const router = Router();
    const authenticateUser = deps.authenticateUser ?? (
        deps.accountRevocation
            ? createAuthenticateUser({ accountRevocation: deps.accountRevocation })
            : defaultAuthenticateUser
    );
    const service = deps.messagingService ?? defaultMessagingService;
    const redisRuntime = deps.redisRuntime ?? null;
    const convCtrl = createConversationControllers(service);
    const msgCtrl = createMessageControllers(service);

    const writeLimit = deps.writeLimit ?? (redisRuntime
        ? createRedisHttpRateLimiter({
            redisClient: redisRuntime.cmdClient,
            prefix: redisRuntime.prefix,
            name: "write",
            windowMs: 60 * 1000,
            max: Number(process.env.MESSAGING_WRITE_RATE_LIMIT_MAX || 120),
            message: "Too many write requests, please slow down",
            failClosed: true
        })
        : createRateLimiter({
            windowMs: 60 * 1000,
            max: Number(process.env.MESSAGING_WRITE_RATE_LIMIT_MAX || 120),
            message: "Too many write requests, please slow down"
        }));
    const readLimit = deps.readLimit ?? (redisRuntime
        ? createRedisHttpRateLimiter({
            redisClient: redisRuntime.cmdClient,
            prefix: redisRuntime.prefix,
            name: "read",
            windowMs: 60 * 1000,
            max: Number(process.env.MESSAGING_READ_RATE_LIMIT_MAX || 240),
            message: "Too many requests, please slow down",
            failClosed: true
        })
        : createRateLimiter({
            windowMs: 60 * 1000,
            max: Number(process.env.MESSAGING_READ_RATE_LIMIT_MAX || 240),
            message: "Too many requests, please slow down"
        }));

    router.use(authenticateUser);

    // Conversations
    router.get("/conversations", readLimit, convCtrl.listMine);
    router.post("/conversations/direct", writeLimit, convCtrl.createDirect);
    router.post("/conversations/group/:groupId", writeLimit, convCtrl.createGroup);
    router.get("/conversations/:conversationId", readLimit, convCtrl.getOne);
    router.patch("/conversations/:conversationId/state", writeLimit, convCtrl.updateState);
    router.post("/conversations/:conversationId/participants", writeLimit, convCtrl.addParticipant);
    router.delete("/conversations/:conversationId/participants/:userId", writeLimit, convCtrl.removeParticipant);

    // Conversation messages & watermarks
    router.get("/conversations/:conversationId/messages", readLimit, msgCtrl.listHistory);
    router.post("/conversations/:conversationId/messages", writeLimit, msgCtrl.send);
    router.get("/conversations/:conversationId/watermarks", readLimit, msgCtrl.getWatermarks);

    // Single message & receipt operations
    router.patch("/messages/:messageId", writeLimit, msgCtrl.edit);
    router.delete("/messages/:messageId", writeLimit, msgCtrl.softDelete);
    router.post("/messages/:messageId/delivered", writeLimit, msgCtrl.markDelivered);
    router.post("/messages/:messageId/read", writeLimit, msgCtrl.markRead);

    return router;
}

const router = createMessagingRouter();
export default router;
