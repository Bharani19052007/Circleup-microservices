import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";

import {
    authorizeMessagingLifecycleCaller,
    RevocationError
} from "../services/accountRevocation.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../proto/messaging.proto");
const HEX64_REGEX = /^[a-fA-F0-9]{64}$/;

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const messagingProto = grpc.loadPackageDefinition(packageDef).circleup.messaging.v1;

function mapError(error) {
    if (error instanceof RevocationError) {
        const code = {
            INVALID_ARGUMENT: grpc.status.INVALID_ARGUMENT,
            UNAUTHENTICATED: grpc.status.UNAUTHENTICATED,
            PERMISSION_DENIED: grpc.status.PERMISSION_DENIED,
            UNAVAILABLE: grpc.status.UNAVAILABLE
        }[error.code] ?? grpc.status.INTERNAL;
        return { code, details: code === grpc.status.INTERNAL ? "Internal server error" : error.message };
    }
    return { code: grpc.status.INTERNAL, details: "Internal server error" };
}

export function validateMessagingGrpcConfig(env = process.env) {
    const host = env.GRPC_HOST || "0.0.0.0";
    const port = Number(env.GRPC_PORT ?? 50055);
    const certPath = env.GRPC_TLS_CERT_PATH;
    const keyPath = env.GRPC_TLS_KEY_PATH;
    const authToMessagingKey = env.AUTH_TO_MESSAGING_GRPC_KEY?.trim();
    const minPort = (env.NODE_ENV || "").trim().toLowerCase() === "test" ? 0 : 1;

    if (!Number.isInteger(port) || port < minPort || port > 65535) {
        throw new Error("Invalid Messaging GRPC_PORT");
    }
    if (!HEX64_REGEX.test(authToMessagingKey || "")) {
        throw new Error("Invalid AUTH_TO_MESSAGING_GRPC_KEY");
    }
    const lower = authToMessagingKey.toLowerCase();
    for (const otherName of ["MESSAGING_TO_AUTH_GRPC_KEY", "MESSAGING_TO_GROUP_GRPC_KEY"]) {
        const other = env[otherName]?.trim().toLowerCase();
        if (other && other === lower) {
            throw new Error(`AUTH_TO_MESSAGING_GRPC_KEY must be distinct from ${otherName}`);
        }
    }
    if (!certPath || !keyPath || !fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
        throw new Error("Messaging gRPC TLS certificate files missing");
    }
    return { host, port, certPath, keyPath, authToMessagingKey };
}

export function createMessagingGrpcServer({ accountRevocation, authToMessagingKey }) {
    if (!accountRevocation || !HEX64_REGEX.test(authToMessagingKey || "")) {
        throw new Error("accountRevocation handler and valid authToMessagingKey are required");
    }
    const server = new grpc.Server();
    server.addService(messagingProto.MessagingService.service, {
        NotifyAccountLifecycle: async (call, callback) => {
            try {
                authorizeMessagingLifecycleCaller(call, authToMessagingKey);
                const res = await accountRevocation.handleEvent(call.request);
                callback(null, res);
            } catch (error) {
                callback(mapError(error));
            }
        }
    });
    return server;
}

export async function startMessagingGrpcServer({ accountRevocation, env = process.env } = {}) {
    const cfg = validateMessagingGrpcConfig(env);
    const server = createMessagingGrpcServer({ accountRevocation, authToMessagingKey: cfg.authToMessagingKey });
    const creds = grpc.ServerCredentials.createSsl(null, [{
        private_key: fs.readFileSync(cfg.keyPath),
        cert_chain: fs.readFileSync(cfg.certPath)
    }], false);

    const boundPort = await new Promise((resolve, reject) => {
        server.bindAsync(`${cfg.host}:${cfg.port}`, creds, (err, port) => err ? reject(err) : resolve(port));
    });
    return { server, port: boundPort };
}

export function stopMessagingGrpcServer(server) {
    return new Promise((resolve) => {
        if (!server) return resolve();
        const timer = setTimeout(() => { server.forceShutdown(); resolve(); }, 5_000);
        if (typeof timer.unref === "function") timer.unref();
        server.tryShutdown(() => { clearTimeout(timer); resolve(); });
    });
}
