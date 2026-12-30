import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { buildServiceMetadata, isValidServiceKey } from "../utils/grpcUtils.js";
import { AppError, isValidUuid } from "../utils/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../proto/media.proto");

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const mediaProto = grpc.loadPackageDefinition(packageDef).circleup.media.v1;

let cachedClient = null;

export function createMediaGrpcClient(env = process.env) {
    const host = env.MEDIA_GRPC_HOST?.trim();
    const port = Number(env.MEDIA_GRPC_PORT || 50054);
    const caPath = env.MEDIA_GRPC_CA_PATH?.trim();
    const serviceKey = env.EXPENSE_TO_MEDIA_GRPC_KEY?.trim();
    const serverName = env.MEDIA_GRPC_TLS_SERVER_NAME?.trim();

    if (!host || !caPath || !fs.existsSync(caPath) || !isValidServiceKey(serviceKey)) {
        return null;
    }

    const creds = grpc.credentials.createSsl(fs.readFileSync(caPath));
    const opts = serverName ? { "grpc.ssl_target_name_override": serverName } : undefined;
    const client = new mediaProto.MediaService(`${host}:${port}`, creds, opts);
    return { client, serviceKey };
}

export async function getGroupMedia(groupId, { requestId = null, timeoutMs = 8000, env = process.env, clientOverride = null } = {}) {
    if (!isValidUuid(groupId)) {
        throw new AppError(400, "INVALID_UUID", "Invalid group ID");
    }
    const bundle = clientOverride ?? (cachedClient ??= createMediaGrpcClient(env));
    if (!bundle) {
        throw new AppError(503, "MEDIA_UNAVAILABLE", "Media gRPC client is not configured");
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
        bundle.client.GetGroupMedia(
            { group_id: groupId },
            metadata,
            { deadline: new Date(Date.now() + timeoutMs) },
            (err, res) => {
                if (err) {
                    return reject(new AppError(503, "MEDIA_UNAVAILABLE", "Media receipt verification failed"));
                }
                resolve(Array.isArray(res?.media) ? res.media : []);
            }
        );
    });
}

export function closeMediaGrpcClient() {
    if (cachedClient?.client) {
        cachedClient.client.close();
        cachedClient = null;
    }
}
