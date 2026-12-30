import dns from "node:dns";
import dotenv from "dotenv";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { validatePeerConfig } = await import("./utils/grpcUtils.js");
validatePeerConfig(process.env);
const { default: app } = await import("./app.js");
const { closeDbPool } = await import("./config/db.js");
const { closeAuthGrpcClient } = await import("./grpc/auth.client.js");
const { closeGroupGrpcClient } = await import("./grpc/group.client.js");
const { closeMediaGrpcClient } = await import("./grpc/media.client.js");
const { createExpenseService } = await import("./services/expense.service.js");
const { startExpenseGrpcServer } = await import("./grpc/expense.server.js");

const { createDispatcher } = await import("./services/outboxDispatcher.js");
const dispatcher = createDispatcher();
const PORT = Number(process.env.PORT || 5006);
const grpcEnabled = (process.env.EXPENSE_GRPC_ENABLED || "false").trim().toLowerCase() === "true";

const httpServer = createServer(app);
let grpcRuntime = null;
let stopping = false;

async function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log("Shutting down Expense Service...");
    await dispatcher.stop();
    closeAuthGrpcClient();
    closeGroupGrpcClient();
    closeMediaGrpcClient();
    await Promise.all([
        httpServer.listening
            ? new Promise((resolve) => {
                const t = setTimeout(() => httpServer.closeAllConnections(), 10_000);
                httpServer.close(() => { clearTimeout(t); resolve(); });
            })
            : Promise.resolve(),
        grpcRuntime ? grpcRuntime.stop() : Promise.resolve(),
        closeDbPool()
    ]);
    console.log("Expense Service shutdown complete");
}

try {
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
        throw new Error("Invalid Expense PORT");
    }

    if (grpcEnabled) {
        grpcRuntime = await startExpenseGrpcServer({ expenseService: createExpenseService() });
        console.log(`Expense gRPC TLS server listening on port ${grpcRuntime.port}`);
    } else {
        console.log("Expense gRPC server disabled");
    }

    httpServer.listen(PORT, "0.0.0.0");
    await once(httpServer, "listening");
    console.log(`Expense REST server listening on port ${PORT}`);

    dispatcher.start();
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
} catch (err) {
    console.error("Expense Service startup failed:", err?.message || "ERROR");
    process.exitCode = 1;
    await shutdown();
    process.exit(1);
}
