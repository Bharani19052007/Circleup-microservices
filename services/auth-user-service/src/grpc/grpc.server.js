import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    getUserProfileHandler,
    getUsersByIdsHandler,
    getUserDetailsHandler,
    checkUserStatusHandler
} from "./handlers/auth.handler.js";

import {
    withGroupServiceAuth,
    withMediaOrMessagingServiceAuth,
    withGroupMediaOrMessagingServiceAuth
} from "./grpc.auth.js";

import {
    isValidHex64Key,
    assertDistinctServiceKeys
} from "../utils/errors.js";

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

const createAuthGrpcServer = (handlersOverride = null) => {
    const server = new grpc.Server();
    const handlers = handlersOverride ?? {
        GetUserProfile: withGroupServiceAuth(getUserProfileHandler),
        GetUsersByIds: withGroupServiceAuth(getUsersByIdsHandler),
        GetUserDetails: withMediaOrMessagingServiceAuth(getUserDetailsHandler),
        CheckUserStatus: withGroupMediaOrMessagingServiceAuth(checkUserStatusHandler)
    };

    server.addService(authPackage.AuthService.service, handlers);
    return server;
};

const grpcServer = createAuthGrpcServer();

const validateGrpcServerConfig = (env = process.env) => {
    const GRPC_HOST = env.GRPC_HOST || "0.0.0.0";
    const GRPC_PORT = Number(env.GRPC_PORT ?? 50051);

    const CERT_PATH = env.GRPC_TLS_CERT_PATH ||
        path.resolve(__dirname, "../../certs/auth.crt");

    const KEY_PATH = env.GRPC_TLS_KEY_PATH ||
        path.resolve(__dirname, "../../certs/auth-service.key");

    const groupKey = env.GROUP_TO_AUTH_GRPC_KEY;
    const mediaKey = env.MEDIA_TO_AUTH_GRPC_KEY;
    const messagingKey = env.MESSAGING_TO_AUTH_GRPC_KEY;
    const normalizedNodeEnv = ((env.NODE_ENV ?? process.env.NODE_ENV) || "").trim().toLowerCase();
    const minPort = normalizedNodeEnv === "test" ? 0 : 1;

    if (!Number.isInteger(GRPC_PORT) || GRPC_PORT < minPort || GRPC_PORT > 65535) {
        throw new Error("Invalid GRPC_PORT configuration");
    }

    if (!isValidHex64Key(groupKey)) {
        throw new Error("Invalid GROUP_TO_AUTH_GRPC_KEY configuration");
    }

    if (!isValidHex64Key(mediaKey)) {
        throw new Error("Invalid MEDIA_TO_AUTH_GRPC_KEY configuration");
    }

    if ((normalizedNodeEnv === "production" || (typeof messagingKey === "string" && messagingKey.trim() !== "")) &&
        !isValidHex64Key(messagingKey)) {
        throw new Error("Invalid MESSAGING_TO_AUTH_GRPC_KEY configuration");
    }

    for (const name of ["NOTIFICATION_TO_AUTH_GRPC_KEY", "AUTH_TO_NOTIFICATION_GRPC_KEY", "EXPENSE_TO_AUTH_GRPC_KEY", "AUTH_TO_EXPENSE_GRPC_KEY", "PAYMENT_TO_AUTH_GRPC_KEY", "AUTH_TO_PAYMENT_GRPC_KEY"]) {
        if (env[name] && !isValidHex64Key(env[name])) throw new Error("Invalid " + name);
    }
    assertDistinctServiceKeys([
        ["NOTIFICATION_TO_AUTH_GRPC_KEY", env.NOTIFICATION_TO_AUTH_GRPC_KEY],
        ["AUTH_TO_NOTIFICATION_GRPC_KEY", env.AUTH_TO_NOTIFICATION_GRPC_KEY],
        ["AUTH_TO_MESSAGING_GRPC_KEY", env.AUTH_TO_MESSAGING_GRPC_KEY],
        ["EXPENSE_TO_AUTH_GRPC_KEY", env.EXPENSE_TO_AUTH_GRPC_KEY],
        ["AUTH_TO_EXPENSE_GRPC_KEY", env.AUTH_TO_EXPENSE_GRPC_KEY],
        ["PAYMENT_TO_AUTH_GRPC_KEY", env.PAYMENT_TO_AUTH_GRPC_KEY],
        ["AUTH_TO_PAYMENT_GRPC_KEY", env.AUTH_TO_PAYMENT_GRPC_KEY],
        ["GROUP_TO_AUTH_GRPC_KEY", groupKey],
        ["MEDIA_TO_AUTH_GRPC_KEY", mediaKey],
        ["MESSAGING_TO_AUTH_GRPC_KEY", messagingKey],
        ["AUTH_SERVICE_SECRET", env.AUTH_SERVICE_SECRET],
        ["AUTH_TO_GROUP_GRPC_KEY", env.AUTH_TO_GROUP_GRPC_KEY]
    ]);

    if (!fs.existsSync(CERT_PATH)) {
        throw new Error(`TLS certificate not found: ${CERT_PATH}`);
    }

    if (!fs.existsSync(KEY_PATH)) {
        throw new Error(`TLS private key not found: ${KEY_PATH}`);
    }

    return {
        GRPC_HOST,
        GRPC_PORT,
        CERT_PATH,
        KEY_PATH
    };
};

const startGrpcServer = async (options = {}) => {
    const targetServer = options.server ?? grpcServer;
    const env = options.env ?? process.env;
    const {
        GRPC_HOST,
        GRPC_PORT,
        CERT_PATH,
        KEY_PATH
    } = validateGrpcServerConfig(env);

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

    const boundPort = await new Promise((resolve, reject) => {
        targetServer.bindAsync(
            `${GRPC_HOST}:${GRPC_PORT}`,
            credentials,
            (error, port) => {
                if (error) {
                    return reject(error);
                }

                resolve(port);
            }
        );
    });

    console.log(
        `Auth gRPC TLS server running on ${GRPC_HOST}:${boundPort}`
    );

    return {
        server: targetServer,
        port: boundPort
    };
};

const stopGrpcServer = (targetServer = grpcServer) => {
    return new Promise((resolve) => {
        targetServer.tryShutdown(() => resolve());
    });
};

export {
    grpcServer,
    createAuthGrpcServer,
    validateGrpcServerConfig,
    startGrpcServer,
    stopGrpcServer
};
