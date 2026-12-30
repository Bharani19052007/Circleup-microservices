import { AppError, isPlainObject } from "../utils/errors.js";

export function createExpenseControllers(service) {
    return {
        async createExpense(req, res, next) {
            try {
                if (!isPlainObject(req.body)) throw new AppError(400, "INVALID_BODY", "Request body is required");
                const result = await service.createExpense({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    body: req.body
                });
                return res.status(result.created ? 201 : 200).json({
                    success: true,
                    message: result.created ? "Expense created" : "Expense already recorded",
                    data: result.expense
                });
            } catch (err) {
                return next(err);
            }
        },

        async listGroupExpenses(req, res, next) {
            try {
                const data = await service.listGroupExpenses({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    groupId: req.params.groupId,
                    query: req.query
                });
                return res.status(200).json({ success: true, data });
            } catch (err) {
                return next(err);
            }
        },

        async getExpenseDetails(req, res, next) {
            try {
                const data = await service.getExpenseDetails({
                    expectedGroupId: req.query.groupId,
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    expenseId: req.params.expenseId
                });
                return res.status(200).json({ success: true, data });
            } catch (err) {
                return next(err);
            }
        },

        async updateExpense(req, res, next) {
            try {
                if (!isPlainObject(req.body)) throw new AppError(400, "INVALID_BODY", "Request body is required");
                const data = await service.updateExpense({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    expenseId: req.params.expenseId,
                    body: req.body
                });
                return res.status(200).json({ success: true, message: "Expense updated", data });
            } catch (err) {
                return next(err);
            }
        },

        async voidExpense(req, res, next) {
            try {
                const body = isPlainObject(req.body) ? req.body : {};
                const data = await service.voidExpense({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    expenseId: req.params.expenseId,
                    reason: body.reason ?? null,
                    version: body.version ?? null
                });
                return res.status(200).json({ success: true, message: "Expense voided", data });
            } catch (err) {
                return next(err);
            }
        },

        async attachReceipt(req, res, next) {
            try {
                if (!isPlainObject(req.body)) throw new AppError(400, "INVALID_BODY", "Request body is required");
                const data = await service.attachReceipt({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    expenseId: req.params.expenseId,
                    body: req.body
                });
                return res.status(201).json({ success: true, message: "Receipt attached", data });
            } catch (err) {
                return next(err);
            }
        },

        async getGroupBalances(req, res, next) {
            try {
                const data = await service.getGroupBalances({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    groupId: req.params.groupId,
                    currency: req.query.currency || null
                });
                return res.status(200).json({ success: true, data });
            } catch (err) {
                return next(err);
            }
        },

        async getMyBalance(req, res, next) {
            try {
                const data = await service.getMyBalance({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    groupId: req.params.groupId,
                    currency: req.query.currency || null
                });
                return res.status(200).json({ success: true, data });
            } catch (err) {
                return next(err);
            }
        },

        async recordSettlement(req, res, next) {
            try {
                if (!isPlainObject(req.body)) throw new AppError(400, "INVALID_BODY", "Request body is required");
                const result = await service.recordSettlement({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    groupId: req.params.groupId,
                    body: req.body
                });
                return res.status(result.created ? 201 : 200).json({
                    success: true,
                    message: result.created ? "Manual settlement recorded (pending confirmation)" : "Settlement already recorded",
                    data: result.settlement
                });
            } catch (err) {
                return next(err);
            }
        },

        async confirmSettlement(req, res, next) {
            try {
                const data = await service.confirmSettlement({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    settlementId: req.params.settlementId
                });
                return res.status(200).json({ success: true, message: "Settlement confirmed", data });
            } catch (err) {
                return next(err);
            }
        },

        async cancelSettlement(req, res, next) {
            try {
                const body = isPlainObject(req.body) ? req.body : {};
                const data = await service.cancelSettlement({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    settlementId: req.params.settlementId,
                    reason: body.reason ?? null
                });
                return res.status(200).json({ success: true, message: "Settlement cancelled", data });
            } catch (err) {
                return next(err);
            }
        },

        async listSettlements(req, res, next) {
            try {
                const data = await service.listSettlements({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    groupId: req.params.groupId,
                    query: req.query
                });
                return res.status(200).json({ success: true, data });
            } catch (err) {
                return next(err);
            }
        },

        async listGroupHistory(req, res, next) {
            try {
                const data = await service.listGroupHistory({
                    actorId: req.user.id,
                    token: req.token,
                    requestId: req.requestId,
                    groupId: req.params.groupId,
                    query: req.query
                });
                return res.status(200).json({ success: true, data });
            } catch (err) {
                return next(err);
            }
        }
    };
}
