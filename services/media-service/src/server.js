import "dotenv/config";
import { createServer } from "node:http";
import { once } from "node:events";

import app from "./app.js";
import { startMediaGrpcServer, stopMediaGrpcServer } from "./grpc/mediaServer.js";
import { closeGroupClient } from "./grpc/groupClient.js";
import { closeAuthClient } from "./grpc/authClient.js";

const PORT = Number(process.env.PORT || 5004);
const HOST = "0.0.0.0";
const grpcEnabled = process.env.MEDIA_GRPC_ENABLED !== "false";

const httpServer = createServer(app);
let grpcStarted = false;
let stopping = false;

const stopRestServer = () => {
    if (!httpServer.listening) {
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn("Forcing Media REST connections to close");
            httpServer.closeAllConnections();
        }, 10000);

        httpServer.close(() => {
            clearTimeout(timeout);
            console.log("Media REST server stopped");
            resolve();
        });
    });
};

const shutdown = async () => {
    if (stopping) {
        return;
    }

    stopping = true;
    console.log("Shutting down Media Service...");

    closeGroupClient();
    closeAuthClient();

    await Promise.all([
        stopRestServer(),
        grpcStarted ? stopMediaGrpcServer() : Promise.resolve()
    ]);

    console.log("Media Service shutdown complete");
};

try {
    if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
        throw new Error("Invalid Media REST PORT configuration");
    }

    if (grpcEnabled) {
        await startMediaGrpcServer();
        grpcStarted = true;
    } else {
        console.log("Media gRPC server disabled");
    }

    httpServer.listen(PORT, HOST);
    await once(httpServer, "listening");
    console.log(`Media REST server running on ${HOST}:${PORT}`);

    httpServer.on("error", (error) => {
        console.error("Media REST server error:", error.message);
        process.exitCode = 1;
        void shutdown();
    });

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
} catch (error) {
    console.error("Media service startup failed:", error.message);
    process.exitCode = 1;
    await shutdown();
    process.exit(1);
}
