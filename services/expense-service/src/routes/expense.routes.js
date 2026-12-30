import { waitForChange } from "../services/outboxDispatcher.js";
import { Router } from "express";
import { createAuthMiddleware } from "../middleware/auth.middleware.js";
import { createExpenseControllers } from "../controllers/expense.controller.js";
import { createExpenseService } from "../services/expense.service.js";
import { createRateLimiter } from "../middleware/rateLimit.js";

export function createExpenseRouter(deps = {}) {
    const router = Router();
    const service = deps.expenseService ?? createExpenseService(deps);
    const ctrl = createExpenseControllers(service);
    const authenticate = deps.authenticate ?? createAuthMiddleware(deps);
    const writeLimit = deps.writeLimit ?? createRateLimiter({
        windowMs: 60_000,
        max: Number(process.env.EXPENSE_WRITE_RATE_LIMIT_MAX || 60),
        message: "Too many expense write requests, please try again later"
    });

    router.use(authenticate);

    // Group-scoped collection & ledger routes (registered before /:expenseId)
    router.get("/groups/:groupId/cards/:kind/:entityId", async (req, res, next) => {
        try {
            const data = await service.getCard({ ...req.params, actorId: req.user.id,
                token: req.token, requestId: req.requestId });
            res.set("Cache-Control", "no-store").json({ success: true, data });
        } catch (error) { next(error); }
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
        } catch (error) { next(error); }
    });
    router.delete("/:expenseId/receipts/:receiptId", writeLimit, async (req, res, next) => {
        try {
            const data = await service.removeReceipt({ ...req.params, actorId: req.user.id,
                token: req.token, requestId: req.requestId });
            res.json({ success: true, data });
        } catch (error) { next(error); }
    });
    router.get("/groups/:groupId", ctrl.listGroupExpenses);
    router.get("/groups/:groupId/balances", ctrl.getGroupBalances);
    router.get("/groups/:groupId/balances/me", ctrl.getMyBalance);
    router.get("/groups/:groupId/history", ctrl.listGroupHistory);
    router.get("/groups/:groupId/settlements", ctrl.listSettlements);
    router.post("/groups/:groupId/settlements", writeLimit, ctrl.recordSettlement);

    // Settlement state transitions
    router.post("/settlements/:settlementId/confirm", writeLimit, ctrl.confirmSettlement);
    router.post("/settlements/:settlementId/cancel", writeLimit, ctrl.cancelSettlement);

    // Expense CRUD & receipts
    router.post("/", writeLimit, ctrl.createExpense);
    router.get("/:expenseId", ctrl.getExpenseDetails);
    router.patch("/:expenseId", writeLimit, ctrl.updateExpense);
    router.post("/:expenseId/void", writeLimit, ctrl.voidExpense);
    router.delete("/:expenseId", writeLimit, ctrl.voidExpense);
    router.post("/:expenseId/receipts", writeLimit, ctrl.attachReceipt);

    return router;
}
