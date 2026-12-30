export function createPaymentControllers(service) {
    return {
        async createRequest(req, res, next) {
            try {
                const result = await service.createPaymentRequest({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    groupId: req.params.groupId, body: req.body || {}
                });
                res.status(result.created ? 201 : 200).json({ success: true, data: result.request });
            } catch (err) { next(err); }
        },
        async listRequests(req, res, next) {
            try {
                const data = await service.listGroupRequests({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    groupId: req.params.groupId, query: req.query
                });
                res.json({ success: true, data });
            } catch (err) { next(err); }
        },
        async getRequestDetails(req, res, next) {
            try {
                const data = await service.getRequestDetails({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    paymentRequestId: req.params.requestId
                });
                res.json({ success: true, data });
            } catch (err) { next(err); }
        },
        async cancelRequest(req, res, next) {
            try {
                const data = await service.cancelRequest({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    paymentRequestId: req.params.requestId, reason: req.body?.reason
                });
                res.json({ success: true, data });
            } catch (err) { next(err); }
        },
        async createAttempt(req, res, next) {
            try {
                const result = await service.createAttempt({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    paymentRequestId: req.params.requestId, body: req.body || {}
                });
                res.status(result.created ? 201 : 200).json({
                    success: true,
                    data: result.attempt,
                    checkoutLabel: result.checkoutLabel
                });
            } catch (err) { next(err); }
        },
        async simulateSandbox(req, res, next) {
            try {
                const data = await service.simulateSandboxAttempt({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    attemptId: req.params.attemptId, outcome: req.body?.outcome ?? "captured"
                });
                res.json({ success: true, data });
            } catch (err) { next(err); }
        },
        async listTransactions(req, res, next) {
            try {
                const data = await service.listGroupTransactions({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    groupId: req.params.groupId, query: req.query
                });
                res.json({ success: true, data });
            } catch (err) { next(err); }
        },
        async requestRefund(req, res, next) {
            try {
                const result = await service.requestRefund({
                    actorId: req.user.id, token: req.token, requestId: req.requestId,
                    transactionId: req.params.transactionId, body: req.body || {}
                });
                res.status(result.created ? 201 : 200).json({ success: true, data: result.refund });
            } catch (err) { next(err); }
        },
        async handleWebhook(req, res, next) {
            try {
                const data = await service.handleWebhook({
                    providerName: req.params.provider,
                    rawBody: req.rawBody ?? req.body,
                    headers: req.headers
                });
                res.status(200).json({ success: true, data });
            } catch (err) { next(err); }
        }
    };
}
