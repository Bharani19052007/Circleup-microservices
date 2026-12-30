import "dotenv/config";

import { createServer } from "node:http";
import { once } from "node:events";

import app from "./app.js";
import { closePeers } from "./grpc/peer.client.js";

import {
    startGrpcServer,
    stopGrpcServer
} from "./grpc/grpc.server.js";
import { closeLocationClient } from "./grpc/location.client.js";
import { closeAuthClient, checkUserStatus } from "./grpc/auth.client.js";
import { closeMediaClient } from "./grpc/media.client.js";
import db from "./config/supabase.js";
import { createLifecycleHandler, createSupabaseLifecycleStore, getActiveLifecycleHandler, setActiveLifecycleHandler } from "./calls/lifecycle.js";


// ==========================================
// 1. SERVER CONFIGURATION
// ==========================================

const PORT = Number(process.env.PORT || 3002);

const httpServer = createServer(app);

let grpcStarted = false;
let stopping = false;


// ==========================================
// 2. START REST AND GRPC SERVERS
// ==========================================

async function startServers() {

    // Validate REST port
    if (
        !Number.isInteger(PORT) ||
        PORT < 1 ||
        PORT > 65535
    ) {
        throw new Error("Invalid REST server port");
    }

    // Ensure NotifyAccountLifecycle stays durable even if LiveKit calling is disabled.
    if (!getActiveLifecycleHandler()) {
        setActiveLifecycleHandler(createLifecycleHandler({
            lifecycleStore: createSupabaseLifecycleStore(db),
            statusOf: checkUserStatus,
            evictUserCalls: async () => {}
        }));
    }

    // Start gRPC server
    await startGrpcServer();

    grpcStarted = true;

    // Start REST server
    httpServer.listen(PORT);

    await once(httpServer, "listening");
    app.locals.calls?.start();

    console.log("====================================");
    console.log("CircleUp Group Microservice");
    console.log(`REST server running on port ${PORT}`);
    console.log(`http://localhost:${PORT}`);
    console.log(`Health: http://localhost:${PORT}/health`);
    console.log("REST and gRPC servers started successfully");
    console.log("====================================");
}


// ==========================================
// 3. STOP REST SERVER
// ==========================================

function stopRestServer() {

    if (!httpServer.listening) {
        return Promise.resolve();
    }

    return new Promise((resolve) => {

        const timeout = setTimeout(() => {

            console.warn(
                "Forcing REST connections to close"
            );

            httpServer.closeAllConnections();

        }, 10000);

        httpServer.close(() => {

            clearTimeout(timeout);

            console.log(
                "REST server stopped successfully"
            );

            resolve();
        });
    });
}


// ==========================================
// 4. GRACEFUL SHUTDOWN
// ==========================================

async function shutdown() {

    if (stopping) {
        return;
    }

    stopping = true;

    // Even a stalled dependency must not outlive the container stop budget.
    const watchdog = setTimeout(() => {
        console.error("Group shutdown deadline exceeded");
        process.exit(1);
    }, 25000);
    watchdog.unref();

    console.log("====================================");
    console.log("Shutting down Group Service...");

    closeLocationClient();
    closeAuthClient();
    closeMediaClient();

    await Promise.all([
        stopRestServer(),

        grpcStarted
            ? stopGrpcServer()
            : Promise.resolve()
    ]);

    await app.locals.calls?.stop();
    closePeers();
    closeLocationClient();
    clearTimeout(watchdog);
    // Some TLS forwarding sockets outlive grpc-js forceShutdown. After the
    // application has drained, allow one second to flush before closing them.
    setTimeout(() => process.exit(process.exitCode ?? 0), 1000).unref();
    console.log("All servers stopped");
    console.log("====================================");
}


// ==========================================
// 5. START APPLICATION
// ==========================================

try {

    await startServers();

    // Handle runtime REST server errors
    httpServer.on("error", (error) => {

        console.error(
            "REST server error:",
            error.message
        );

        process.exitCode = 1;

        void shutdown();
    });

    // Handle Ctrl + C
    process.on("SIGINT", shutdown);

    // Handle termination signal
    process.on("SIGTERM", shutdown);

} catch (error) {

    console.error(
        "Server startup failed:",
        error.message
    );

    process.exitCode = 1;

    await shutdown();
}