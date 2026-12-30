import express, { Router } from "express";
import { createAuthMiddleware } from "../middleware/auth.middleware.js";
import { createPaymentControllers } from "../controllers/payment.controller.js";
import { createPaymentService } from "../services/payment.service.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { waitForChange } from "../services/outboxDispatcher.js";

export function createWebhookRouter(deps = {}) {
    const router = Router();
    const service = deps.paymentService ?? createPaymentService(deps);
    const ctrl = createPaymentControllers(service);
    const webhookLimit = deps.webhookLimit ?? createRateLimiter({
        windowMs: 60_000,
        max: Number(process.env.PAYMENT_WEBHOOK_RATE_LIMIT_MAX || 120),
        message: "Too many webhook requests"
    });
    // Raw bytes REQUIRED for HMAC-SHA256 verification before any JSON parsing.
    router.post(
        "/:provider",
        webhookLimit,
        express.raw({ type: () => true, limit: "64kb" }),
        (req, _res, next) => { req.rawBody = req.body; next(); },
        ctrl.handleWebhook
    );
    return router;
}

export function createPaymentRouter(deps = {}) {
    const router = Router();
    const service = deps.paymentService ?? createPaymentService(deps);
    const ctrl = createPaymentControllers(service);
    const authenticate = deps.authenticate ?? createAuthMiddleware(deps);
    const writeLimit = deps.writeLimit ?? createRateLimiter({
        windowMs: 60_000,
        max: Number(process.env.PAYMENT_WRITE_RATE_LIMIT_MAX || 40),
        message: "Too many payment write requests, please try again later"
    });

    router.use(authenticate);

    router.get("/groups/:groupId/cards/:entityId", async (req, res, next) => {
        try {
            const data = await service.getCard({
                actorId: req.user.id, token: req.token, requestId: req.requestId,
                groupId: req.params.groupId, entityId: req.params.entityId
            });
            res.set("Cache-Control", "no-store").json({ success: true, data });
        } catch (err) { next(err); }
    });

    router.get("/groups/:groupId/events", async (req, res, next) => {
        try {
            const groupId = req.params.groupId.toLowerCase();
            const identity = { groupId, userId: req.user.id, token: req.token, requestId: req.requestId };
            await service.authorizeEvents(identity);
            if (res.destroyed) return;
            const revision = await waitForChange(groupId, req.query.since, res);
            if (res.destroyed) return;
            if (req.query.since && revision !== req.query.since) await service.authorizeEvents(identity);
            res.set("Cache-Control", "no-store").json({ groupId, revision });
        } catch (err) { next(err); }
    });

    router.get("/groups/:groupId/requests", ctrl.listRequests);
    router.post("/groups/:groupId/requests", writeLimit, ctrl.createRequest);
    router.get("/groups/:groupId/transactions", ctrl.listTransactions);

    router.get("/requests/:requestId", ctrl.getRequestDetails);
    router.post("/requests/:requestId/cancel", writeLimit, ctrl.cancelRequest);
    router.post("/requests/:requestId/attempts", writeLimit, ctrl.createAttempt);

    router.post("/attempts/:attemptId/sandbox-simulate", writeLimit, ctrl.simulateSandbox);
    router.post("/transactions/:transactionId/refunds", writeLimit, ctrl.requestRefund);

    return router;
}
