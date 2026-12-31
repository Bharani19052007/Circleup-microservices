import dns from "node:dns";
import dotenv from "dotenv";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Prefer IPv4 DNS results so Docker Desktop environments without IPv6
// avoid AAAA lookup stalls (DNS6 ESERVFAIL) on outbound Supabase calls.
dns.setDefaultResultOrder("ipv4first");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({
    path: path.resolve(__dirname, "../.env")
});

const { default: app } = await import("./app.js");
const { closeLocationClient } = await import("./grpc/client/location.client.js");
const { closeGroupClient } = await import("./grpc/client/group.client.js");
const { closeExpenseClient } = await import("./grpc/client/expense.client.js");
const { closePaymentClient } = await import("./grpc/client/payment.client.js");
const { closeMessagingClient } = await import("./grpc/client/messaging.client.js");

const PORT = Number(process.env.PORT || 5001);
const grpcEnabled = process.env.AUTH_GRPC_ENABLED === "true";
const lifecycleOutboxEnabled = process.env.AUTH_LIFECYCLE_OUTBOX_ENABLED === "true";

let stopGrpcServerFn = null;
let lifecycleDispatcher = null;
let grpcStarted = false;
let stopping = false;
const httpServer = createServer(app);

const stopRestServer = () => {
    if (!httpServer.listening) {
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn("Forcing Auth REST connections to close");
            httpServer.closeAllConnections();
        }, 10000);

        httpServer.close(() => {
            clearTimeout(timeout);
            console.log("Auth REST server stopped");
            resolve();
        });
    });
};

const shutdown = async () => {
    if (stopping) {
        return;
    }

    stopping = true;
    console.log("Shutting down Auth & User Service...");

    closeLocationClient();
    closeGroupClient();
    closeExpenseClient();
    closePaymentClient();
    closeMessagingClient();

    await Promise.all([
        stopRestServer(),
        lifecycleDispatcher ? lifecycleDispatcher.stop() : Promise.resolve(),
        grpcStarted && stopGrpcServerFn ? stopGrpcServerFn() : Promise.resolve()
    ]);

    console.log("Auth & User Service shutdown complete");
};

try {
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
        throw new Error("Invalid Auth REST PORT configuration");
    }

    if (grpcEnabled) {
        const { startGrpcServer, stopGrpcServer } = await import("./grpc/grpc.server.js");
        stopGrpcServerFn = stopGrpcServer;
        await startGrpcServer();
        grpcStarted = true;
    } else {
        console.log("Auth gRPC server disabled");
    }

    if (lifecycleOutboxEnabled) {
        const { createLifecycleOutboxDispatcher } = await import("./services/lifecycleOutbox.js");
        lifecycleDispatcher = createLifecycleOutboxDispatcher();
        lifecycleDispatcher.start();
        console.log("Auth lifecycle outbox dispatcher started");
    } else {
        console.log("Auth lifecycle outbox dispatcher disabled");
    }

    httpServer.listen(PORT, "0.0.0.0");
    await once(httpServer, "listening");
    console.log(`Auth REST server running on port ${PORT}`);

    httpServer.on("error", (error) => {
        console.error("Auth REST server error:", error.message);
        process.exitCode = 1;
        void shutdown();
    });

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
} catch (error) {
    console.error("Auth service startup failed:", error.message);
    process.exitCode = 1;
    await shutdown();
    process.exit(1);
}
