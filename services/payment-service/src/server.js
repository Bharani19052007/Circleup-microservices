import "dotenv/config";
import dns from "node:dns";
import { createApp } from "./app.js";
import { closeDbPool, getPool } from "./config/db.js";
import { createPaymentService } from "./services/payment.service.js";
import { createDispatcher } from "./services/outboxDispatcher.js";
import { createReconciliationWorker } from "./services/reconciliationWorker.js";
import { startPaymentGrpcServer } from "./grpc/payment.server.js";
import { createAuthGrpcClient } from "./grpc/auth.client.js";
import { createGroupGrpcClient } from "./grpc/group.client.js";
import { createExpenseGrpcClient } from "./grpc/expense.client.js";

dns.setDefaultResultOrder("ipv4first");

const port = Number(process.env.PORT || 5007);
const grpcEnabled = (process.env.PAYMENT_GRPC_ENABLED || "false").trim().toLowerCase() === "true";
const outboxEnabled = (process.env.PAYMENT_OUTBOX_ENABLED || "false").trim().toLowerCase() === "true";
const reconciliationEnabled = (process.env.PAYMENT_RECONCILIATION_ENABLED || "false").trim().toLowerCase() === "true";

async function main() {
    let authClient = null;
    let groupClient = null;
    let expenseClient = null;
    if (grpcEnabled) {
        authClient = createAuthGrpcClient(process.env);
        groupClient = createGroupGrpcClient(process.env);
        expenseClient = createExpenseGrpcClient(process.env);
    }

    const paymentService = createPaymentService({
        groupClient,
        expenseClient
    });

    const app = createApp({
        paymentService,
        checkUserStatus: authClient ? (userId, opts) => authClient.checkUserStatus(userId, opts) : undefined
    });

    let grpcHandle = null;
    if (grpcEnabled) {
        grpcHandle = await startPaymentGrpcServer({ paymentService, env: process.env });
        console.log(`Payment gRPC TLS server listening on port ${grpcHandle.port}`);
    }

    const dispatcher = outboxEnabled ? createDispatcher({ pool: getPool() }) : null;
    if (dispatcher) dispatcher.start();

    const reconciler = reconciliationEnabled && expenseClient
        ? createReconciliationWorker({ pool: getPool(), expenseClient })
        : null;
    if (reconciler) reconciler.start();

    const server = app.listen(port, "0.0.0.0", () => {
        console.log(`Payment REST service listening on port ${port} (sandboxMode=true, grpc=${grpcEnabled}, reconciler=${Boolean(reconciler)})`);
    });

    const shutdown = async (signal) => {
        console.log(`Payment service shutting down (${signal})`);
        await reconciler?.stop();
        await dispatcher?.stop();
        await grpcHandle?.stop();
        await new Promise((resolve) => server.close(() => resolve()));
        authClient?.close?.();
        groupClient?.close?.();
        expenseClient?.close?.();
        await closeDbPool();
        process.exit(0);
    };
    process.once("SIGTERM", () => shutdown("SIGTERM"));
    process.once("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
    console.error("Payment service fatal startup error:", err?.message || err);
    process.exit(1);
});
