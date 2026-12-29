import "dotenv/config";
import { createServer } from "node:http";
import { once } from "node:events";

import app from "./app.js";
import { closeDbPool } from "./config/db.js";
import { closeAuthClient } from "./grpc/auth.client.js";
import { closeGroupClient } from "./grpc/group.client.js";
import { createMessagingSocketServer } from "./socket/socket.server.js";

const PORT = Number(process.env.PORT || 5005);
const HOST = process.env.HOST || "0.0.0.0";

const httpServer = createServer(app);
const { closeSocketServer } = createMessagingSocketServer(httpServer);
let stopping = false;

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

    closeAuthClient();
    closeGroupClient();

    await Promise.all([
        closeSocketServer().catch((err) => {
            console.error("Failed to close Socket.IO server:", err?.message);
        }),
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
    console.error("Messaging service startup failed:", error.message);
    process.exitCode = 1;
    await shutdown();
    process.exit(1);
}
