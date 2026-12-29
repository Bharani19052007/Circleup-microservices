import "dotenv/config";
import fs from "node:fs";

import { grpc, groupProto } from "./grpc.config.js";
import { authenticateCall, validateGroupAuthConfig } from "./grpc.auth.js";
import { createGroupHandlers } from "./group.grpc.controller.js";

export function validateGrpcServerConfig(env = process.env) {
    const host = env.GRPC_HOST || "0.0.0.0";
    const port = Number(env.GRPC_PORT ?? 50052);
    const tlsCertPath = env.GRPC_TLS_CERT_PATH;
    const tlsKeyPath = env.GRPC_TLS_KEY_PATH;
    const minPort = ((env.NODE_ENV ?? process.env.NODE_ENV) || "").trim().toLowerCase() === "test" ? 0 : 1;

    if (!Number.isInteger(port) || port < minPort || port > 65535) {
        throw new Error("Invalid GRPC_PORT");
    }

    validateGroupAuthConfig(env);

    if (!tlsCertPath || !tlsKeyPath) {
        throw new Error("gRPC TLS certificate configuration is missing");
    }

    if (!fs.existsSync(tlsCertPath)) {
        throw new Error(`gRPC TLS certificate file not found: ${tlsCertPath}`);
    }

    if (!fs.existsSync(tlsKeyPath)) {
        throw new Error(`gRPC TLS private key file not found: ${tlsKeyPath}`);
    }

    return { host, port, tlsCertPath, tlsKeyPath };
}

export function createGroupGrpcServer(authFn = authenticateCall, deps = {}) {
    const server = new grpc.Server({
        "grpc.max_receive_message_length": 4 * 1024 * 1024,
        "grpc.max_send_message_length": 4 * 1024 * 1024
    });

    const handlers = createGroupHandlers(authFn, deps);
    server.addService(groupProto.GroupService.service, handlers);

    return { server, handlers };
}

const defaultInstance = createGroupGrpcServer(authenticateCall);
const grpcServer = defaultInstance.server;

export function startGrpcServer(options = {}) {
    const env = options.env ?? process.env;
    const targetServer = options.server ?? grpcServer;
    const { host, port, tlsCertPath, tlsKeyPath } = validateGrpcServerConfig(env);

    const serverCredentials = grpc.ServerCredentials.createSsl(
        null,
        [
            {
                private_key: fs.readFileSync(tlsKeyPath),
                cert_chain: fs.readFileSync(tlsCertPath)
            }
        ],
        false
    );

    return new Promise((resolve, reject) => {
        targetServer.bindAsync(
            `${host}:${port}`,
            serverCredentials,
            (error, boundPort) => {
                if (error) {
                    console.error("Failed to start Group gRPC server:", error.message);
                    return reject(error);
                }

                console.log("====================================");
                console.log("CircleUp Group gRPC Server");
                console.log(`gRPC server running on ${host}:${boundPort}`);
                console.log("TLS enabled");
                console.log("Authentication enabled");
                console.log("====================================");

                resolve({ server: targetServer, port: boundPort });
            }
        );
    });
}

export function stopGrpcServer(targetServer = grpcServer) {
    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn("Forcing Group gRPC server shutdown");
            targetServer.forceShutdown();
            resolve();
        }, 10000);

        targetServer.tryShutdown((error) => {
            clearTimeout(timeout);
            if (error) {
                console.error("Group gRPC shutdown error:", error.message);
            } else {
                console.log("Group gRPC server stopped successfully");
            }
            resolve();
        });
    });
}

export { grpcServer };
