import "dotenv/config";

import {
    grpc,
    groupProto
} from "./grpc.config.js";

import {
    authenticateCall
} from "./grpc.auth.js";

import {
    createGroupHandlers
} from "./group.grpc.controller.js";


// ==========================================
// 1. GRPC SERVER CONFIGURATION
// ==========================================

const GRPC_HOST =
    process.env.GRPC_HOST || "127.0.0.1";

const GRPC_PORT =
    Number(process.env.GRPC_PORT || 50052);


// ==========================================
// 2. VALIDATE CONFIGURATION
// ==========================================

if (
    !Number.isInteger(GRPC_PORT) ||
    GRPC_PORT < 1 ||
    GRPC_PORT > 65535
) {
    throw new Error("Invalid GRPC_PORT");
}

// Restrict plaintext transport to local development
if (GRPC_HOST !== "127.0.0.1") {
    throw new Error(
        "Configure TLS before enabling remote gRPC access"
    );
}


// ==========================================
// 3. CREATE GRPC SERVER
// ==========================================

const grpcServer = new grpc.Server({

    // Maximum incoming message size: 4 MB
    "grpc.max_receive_message_length":
        4 * 1024 * 1024,

    // Maximum outgoing message size: 4 MB
    "grpc.max_send_message_length":
        4 * 1024 * 1024
});


// ==========================================
// 4. CREATE AUTHENTICATED HANDLERS
// ==========================================

const groupHandlers = createGroupHandlers(
    authenticateCall
);


// ==========================================
// 5. REGISTER GROUP SERVICE
// ==========================================

grpcServer.addService(
    groupProto.GroupService.service,
    groupHandlers
);


// ==========================================
// 6. START GRPC SERVER
// ==========================================

export function startGrpcServer() {

    return new Promise((resolve, reject) => {

        const address = `${GRPC_HOST}:${GRPC_PORT}`;

        grpcServer.bindAsync(
            address,

            // Local development only
            grpc.ServerCredentials.createInsecure(),

            (error, port) => {

                if (error) {

                    console.error(
                        "Failed to start gRPC server:",
                        error.message
                    );

                    return reject(error);
                }

                console.log(
                    "===================================="
                );

                console.log(
                    "CircleUp Group gRPC Server"
                );

                console.log(
                    `gRPC server running on ${GRPC_HOST}:${port}`
                );

                console.log(
                    "Registered gRPC methods:"
                );

                Object.keys(groupHandlers).forEach(
                    (method, index) => {
                        console.log(
                            `${index + 1}. ${method}`
                        );
                    }
                );

                console.log(
                    "===================================="
                );

                resolve(grpcServer);
            }
        );
    });
}


// ==========================================
// 7. GRACEFUL SERVER SHUTDOWN
// ==========================================

export function stopGrpcServer() {

    return new Promise((resolve) => {

        const timeout = setTimeout(() => {

            console.warn(
                "Forcing gRPC server shutdown"
            );

            grpcServer.forceShutdown();

            resolve();

        }, 10000);

        grpcServer.tryShutdown((error) => {

            clearTimeout(timeout);

            if (error) {

                console.error(
                    "gRPC shutdown error:",
                    error.message
                );

            } else {

                console.log(
                    "gRPC server stopped successfully"
                );
            }

            resolve();
        });
    });
}