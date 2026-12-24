import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    getUserProfileHandler,
    getUsersByIdsHandler
} from "./handlers/auth.handler.js";

import { withGroupServiceAuth } from "./grpc.auth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(__dirname, "../proto/auth.proto");

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
const authPackage = protoDescriptor.circleup.auth.v1;

const grpcServer = new grpc.Server();

grpcServer.addService(authPackage.AuthService.service, {
    GetUserProfile: withGroupServiceAuth(getUserProfileHandler),
    GetUsersByIds: withGroupServiceAuth(getUsersByIdsHandler)
});

const startGrpcServer = () => {
    const GRPC_HOST = process.env.GRPC_HOST || "0.0.0.0";
    const GRPC_PORT = Number(process.env.GRPC_PORT || 50051);

    const CERT_PATH = process.env.GRPC_TLS_CERT_PATH ||
        path.resolve(__dirname, "../../certs/auth.crt");

    const KEY_PATH = process.env.GRPC_TLS_KEY_PATH ||
        path.resolve(__dirname, "../../certs/auth-service.key");

    const groupKey = process.env.GROUP_TO_AUTH_GRPC_KEY;

    if (!Number.isInteger(GRPC_PORT) || GRPC_PORT < 1 || GRPC_PORT > 65535) {
        throw new Error("Invalid GRPC_PORT configuration");
    }

    if (!/^[a-fA-F0-9]{64}$/.test(groupKey ?? "")) {
        throw new Error("Invalid GROUP_TO_AUTH_GRPC_KEY configuration");
    }

    if (!fs.existsSync(CERT_PATH)) {
        throw new Error(`TLS certificate not found: ${CERT_PATH}`);
    }

    if (!fs.existsSync(KEY_PATH)) {
        throw new Error(`TLS private key not found: ${KEY_PATH}`);
    }

    const certificate = fs.readFileSync(CERT_PATH);
    const privateKey = fs.readFileSync(KEY_PATH);

    const credentials = grpc.ServerCredentials.createSsl(
        null,
        [
            {
                private_key: privateKey,
                cert_chain: certificate
            }
        ],
        false
    );

    grpcServer.bindAsync(
        `${GRPC_HOST}:${GRPC_PORT}`,
        credentials,
        (error, boundPort) => {
            if (error) {
                console.error("Failed to start Auth gRPC server:", error);
                return;
            }

            console.log(
                `Auth gRPC TLS server running on ${GRPC_HOST}:${boundPort}`
            );

            grpcServer.start();
        }
    );
};

export { grpcServer, startGrpcServer };