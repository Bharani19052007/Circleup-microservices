import "dotenv/config";
import fs from "node:fs";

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

const TLS_CERT_PATH =
    process.env.GRPC_TLS_CERT_PATH;

const TLS_KEY_PATH =
    process.env.GRPC_TLS_KEY_PATH;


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

if (!TLS_CERT_PATH || !TLS_KEY_PATH) {
    throw new Error(
        "gRPC TLS certificate configuration is missing"
    );
}

if (!fs.existsSync(TLS_CERT_PATH)) {
    throw new Error(
        "gRPC TLS certificate file not found"
    );
}

if (!fs.existsSync(TLS_KEY_PATH)) {
    throw new Error(
        "gRPC TLS private key file not found"
    );
}


// ==========================================
// 3. CREATE TLS SERVER CREDENTIALS
// ==========================================

const serverCredentials =
    grpc.ServerCredentials.createSsl(
        null,
        [
            {
                private_key:
                    fs.readFileSync(TLS_KEY_PATH),

                cert_chain:
                    fs.readFileSync(TLS_CERT_PATH)
            }
        ],
        false
    );


// ==========================================
// 4. CREATE GRPC SERVER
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
// 5. CREATE AUTHENTICATED HANDLERS
// ==========================================

const groupHandlers = createGroupHandlers(
    authenticateCall
);


// ==========================================
// 6. REGISTER GROUP SERVICE
// ==========================================

grpcServer.addService(
    groupProto.GroupService.service,
    groupHandlers
);


// ==========================================
// 7. START SECURE GRPC SERVER
// ==========================================

export function startGrpcServer() {

    return new Promise((resolve, reject) => {

        const address =
            `${GRPC_HOST}:${GRPC_PORT}`;

        grpcServer.bindAsync(
            address,
            serverCredentials,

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

                console.log("TLS enabled");

                console.log(
                    "Authentication enabled"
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
// 8. GRACEFUL SERVER SHUTDOWN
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