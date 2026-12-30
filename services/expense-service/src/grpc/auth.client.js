import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { buildServiceMetadata, isValidServiceKey } from "../utils/grpcUtils.js";
import { AppError, isValidUuid } from "../utils/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../proto/auth.proto");

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const authProto = grpc.loadPackageDefinition(packageDef).circleup.auth.v1;

let cachedClient = null;

export function createAuthGrpcClient(env = process.env) {
    const host = env.AUTH_GRPC_HOST?.trim();
    const port = Number(env.AUTH_GRPC_PORT || 50051);
    const caPath = env.AUTH_GRPC_CA_PATH?.trim();
    const serviceKey = env.EXPENSE_TO_AUTH_GRPC_KEY?.trim();
    const serverName = env.AUTH_GRPC_TLS_SERVER_NAME?.trim();

    if (!host || !caPath || !fs.existsSync(caPath) || !isValidServiceKey(serviceKey)) {
        return null;
    }

    const creds = grpc.credentials.createSsl(fs.readFileSync(caPath));
    const opts = serverName ? { "grpc.ssl_target_name_override": serverName } : undefined;
    const client = new authProto.AuthService(`${host}:${port}`, creds, opts);
    return { client, serviceKey };
}

export async function checkUserStatus(userId, { requestId = null, timeoutMs = 5000, env = process.env, clientOverride = null } = {}) {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }
    const bundle = clientOverride ?? (cachedClient ??= createAuthGrpcClient(env));
    if (!bundle) {
        throw new AppError(503, "AUTH_UNAVAILABLE", "Auth gRPC client is not configured");
    }

    const metadata = new grpc.Metadata();
    for (const [k, v] of buildServiceMetadata({
        serviceName: "expense-service",
        serviceKey: bundle.serviceKey,
        requestId
    })) {
        metadata.set(k, v);
    }

    return new Promise((resolve, reject) => {
        bundle.client.CheckUserStatus(
            { user_id: userId },
            metadata,
            { deadline: new Date(Date.now() + timeoutMs) },
            (err, res) => {
                if (err) {
                    return reject(new AppError(503, "AUTH_UNAVAILABLE", "Auth status verification failed"));
                }
                resolve({ exists: Boolean(res?.exists), active: Boolean(res?.active) });
            }
        );
    });
}

export function closeAuthGrpcClient() {
    if (cachedClient?.client) {
        cachedClient.client.close();
        cachedClient = null;
    }
}
