import "dotenv/config";
import { createServer } from "node:http";
import { once } from "node:events";

import { createApp } from "./app.js";
import { closeDbPool, getDbPool } from "./config/db.js";
import { createMessagingRedisRuntime } from "./config/redis.js";
import { closeAuthClient, checkUserStatus } from "./grpc/auth.client.js";
import { closeGroupClient } from "./grpc/group.client.js";
import { createMessagingSocketServer } from "./socket/socket.server.js";

const PORT = Number(process.env.PORT || 5005);
const HOST = process.env.HOST || "0.0.0.0";
const lifecycleGrpcEnabled = (process.env.MESSAGING_LIFECYCLE_GRPC_ENABLED || "").trim().toLowerCase() === "true";

let redisRuntime = null;
let socketApi = null;
let accountRevocation = null;
let grpcServer = null;
let stopGrpcServerFn = null;
let drainTimer = null;
let drainInflight = null;
let stopping = false;

const httpServer = createServer();

const stopRestServer = () => {
    if (!httpServer.listening) {
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn("Forcing Messaging REST connections to close");
            httpServer.closeAllConnections();
        }, 10000);

        httpServer.close(() => {
            clearTimeout(timeout);
            console.log("Messaging REST server stopped");
            resolve();
        });
    });
};

const shutdown = async () => {
    if (stopping) {
        return;
    }

    stopping = true;
    console.log("Shutting down Messaging Service...");

    if (drainTimer) {
        clearInterval(drainTimer);
        drainTimer = null;
    }

    if (drainInflight) {
        await drainInflight.catch(() => {});
    }

    if (grpcServer && stopGrpcServerFn) {
        await stopGrpcServerFn(grpcServer).catch((err) => {
            console.error("Failed to close Messaging gRPC server:", err?.code || err?.name || "ERROR");
        });
        grpcServer = null;
    }

    closeAuthClient();
    closeGroupClient();

    if (socketApi) {
        await socketApi.closeSocketServer().catch((err) => {
            console.error("Failed to close Socket.IO server:", err?.message);
        });
    }

    await Promise.all([
        redisRuntime ? redisRuntime.close().catch((err) => {
            console.error("Failed to close Messaging Redis:", err?.message);
        }) : Promise.resolve(),
        stopRestServer(),
        closeDbPool().catch((err) => {
            console.error("Failed to close DB pool:", err?.message);
        })
    ]);

    console.log("Messaging Service shutdown complete");
};

try {
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
        throw new Error("Invalid Messaging REST PORT configuration");
    }

    redisRuntime = await createMessagingRedisRuntime();

    // Opt-in internal TLS gRPC lifecycle receiver (requires migration 004, TLS cert/key,
    // and dedicated AUTH_TO_MESSAGING_GRPC_KEY). Remains OFF by default on migrations 001-003.
    if (lifecycleGrpcEnabled) {
        const {
            createMessagingAccountRevocation,
            createPgMessagingLifecycleStore
        } = await import("./services/accountRevocation.js");
        const {
            startMessagingGrpcServer,
            stopMessagingGrpcServer,
            validateMessagingGrpcConfig
        } = await import("./grpc/messaging.server.js");

        // Fail closed on missing/conflicting keys or missing TLS certs before touching DB.
        validateMessagingGrpcConfig(process.env);
        const lifecycleStore = createPgMessagingLifecycleStore(getDbPool());
        await lifecycleStore.verifySchemaReady();

        accountRevocation = createMessagingAccountRevocation({
            lifecycleStore,
            statusOf: checkUserStatus,
            redisClient: redisRuntime?.cmdClient ?? null,
            prefix: redisRuntime?.prefix,
            commandTimeoutMs: redisRuntime?.commandTimeoutMs,
            disconnectUserSockets: async (userId, status) => {
                if (!socketApi) {
                    throw new Error("Socket server not initialized");
                }
                socketApi.revokeUserSessions(userId, status);
            }
        });
    } else {
        console.log("Messaging lifecycle gRPC server disabled");
    }

    const app = createApp({ redisRuntime, accountRevocation });
    httpServer.on("request", app);
    socketApi = createMessagingSocketServer(httpServer, { redisRuntime, accountRevocation });

    if (accountRevocation) {
        const { startMessagingGrpcServer, stopMessagingGrpcServer } = await import("./grpc/messaging.server.js");
        stopGrpcServerFn = stopMessagingGrpcServer;
        const started = await startMessagingGrpcServer({ accountRevocation });
        grpcServer = started.server;
        console.log(`Messaging lifecycle gRPC server running internally on port ${started.port}`);

        const drainIntervalMs = Math.min(
            Math.max(Number(process.env.MESSAGING_LIFECYCLE_DRAIN_MS || 5000), 1000),
            60000
        );
        const runDrain = () => {
            drainInflight ??= accountRevocation.drainPendingRevocations()
                .catch((err) => {
                    console.warn("Messaging lifecycle drain deferred:", err?.code || err?.name || "ERROR");
                })
                .finally(() => {
                    drainInflight = null;
                });
        };
        runDrain();
        drainTimer = setInterval(runDrain, drainIntervalMs);
        if (typeof drainTimer.unref === "function") drainTimer.unref();
    }

    httpServer.listen(PORT, HOST);
    await once(httpServer, "listening");
    console.log(`Messaging REST & Socket.IO server running on ${HOST}:${PORT}`);

    httpServer.on("error", (error) => {
        console.error("Messaging REST server error:", error.message);
        process.exitCode = 1;
        void shutdown();
    });

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
} catch (error) {
    console.error("Messaging service startup failed:", error?.message || "STARTUP_ERROR");
    process.exitCode = 1;
    await shutdown();
    process.exit(1);
}
