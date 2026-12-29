import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import { AppError } from "../utils/errors.js";
import {
    RETRYABLE_GRPC_CODES,
    sleep,
    isValidUuid,
    normalizeUuid,
    isValidHex64Key,
    assertDistinctServiceKeys,
    resolveRetryConfig,
    getDeadlineMs,
    createTlsClientConfig,
    loadProtoFile,
    mapGrpcErrorToAppError,
    logGrpcClientEvent
} from "../utils/grpcUtils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "../..");
const PROTO_PATH = path.join(__dirname, "../proto/group.proto");

const grpcObject = loadProtoFile(PROTO_PATH);
const groupProto = grpcObject.circleup?.group?.v1;

if (!groupProto?.GroupService?.service) {
    throw new Error("GroupService definition not found in group.proto");
}

let cachedClient = null;
let cachedSignature = null;

function getGroupClient() {
    if (process.env.GROUP_GRPC_TLS_ENABLED === "false") {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "GROUP_GRPC_TLS_ENABLED cannot be disabled; Group gRPC requires TLS"
        );
    }

    const tlsConfig = createTlsClientConfig({
        host: process.env.GROUP_GRPC_HOST || "group-service",
        port: process.env.GROUP_GRPC_PORT || "50052",
        caPathRaw: process.env.GROUP_GRPC_CA_PATH || "./certs/circleup-ca.pem",
        baseDir: SERVICE_DIR,
        tlsServerName: process.env.GROUP_GRPC_TLS_SERVER_NAME,
        nodeEnv: process.env.NODE_ENV,
        errorCode: "GROUP_CONFIG_ERROR"
    });

    if (cachedClient && cachedSignature === tlsConfig.signature) {
        return cachedClient;
    }

    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }

    cachedClient = new groupProto.GroupService(
        tlsConfig.address,
        tlsConfig.credentials,
        tlsConfig.clientOptions
    );
    cachedSignature = tlsConfig.signature;
    return cachedClient;
}

function createMetadata(accessToken = null, requestId = null) {
    const serviceKey = process.env.MESSAGING_TO_GROUP_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(500, "GROUP_CONFIG_ERROR", "MESSAGING_TO_GROUP_GRPC_KEY is missing or invalid");
    }

    assertDistinctServiceKeys(
        [
            ["MESSAGING_TO_GROUP_GRPC_KEY", serviceKey],
            ["MESSAGING_TO_AUTH_GRPC_KEY", process.env.MESSAGING_TO_AUTH_GRPC_KEY]
        ],
        (message) => new AppError(500, "GROUP_CONFIG_ERROR", message)
    );

    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "messaging-service");
    metadata.set("x-service-key", serviceKey);

    if (typeof requestId === "string" && requestId.trim()) {
        metadata.set("x-request-id", requestId.trim());
    }
    if (accessToken) {
        metadata.set("authorization", `Bearer ${accessToken}`);
    }
    return metadata;
}

function invokeOnce(client, method, request, metadata, deadlineMs) {
    return new Promise((resolve, reject) => {
        client[method](
            request,
            metadata,
            { deadline: new Date(Date.now() + deadlineMs) },
            (error, response) => (error ? reject(error) : resolve(response))
        );
    });
}

async function callGroupRpc(method, request, accessToken = null, options = {}) {
    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : null;
    const client = getGroupClient();
    const metadata = createMetadata(accessToken, requestId);
    const deadlineMs = getDeadlineMs(options.deadlineMs, process.env.GROUP_GRPC_TIMEOUT_MS, 5000);
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeOnce(client, method, request, metadata, deadlineMs);
            logGrpcClientEvent({
                service: "messaging-service",
                targetService: "group-service",
                requestId,
                rpcMethod: method,
                grpcStatus: grpc.status.OK,
                attempt,
                startedAt
            });
            return response;
        } catch (error) {
            lastError = error;
            logGrpcClientEvent({
                service: "messaging-service",
                targetService: "group-service",
                requestId,
                rpcMethod: method,
                grpcStatus: error?.code ?? "ERROR",
                attempt,
                startedAt
            });

            const shouldRetry = attempt < maxAttempts && RETRYABLE_GRPC_CODES.has(error?.code);
            if (!shouldRetry) {
                throw mapGrpcErrorToAppError("Group", "GROUP", error);
            }

            if (retryDelayMs > 0) {
                await sleep(retryDelayMs * attempt);
            }
        }
    }

    throw mapGrpcErrorToAppError("Group", "GROUP", lastError);
}

export async function checkGroupExists(groupId, options = {}) {
    if (!isValidUuid(groupId)) {
        throw new AppError(400, "INVALID_GROUP_ID", "Invalid group ID");
    }
    return callGroupRpc("CheckGroupExists", { group_id: normalizeUuid(groupId) }, null, options);
}

export async function checkMembership(groupId, userId, accessToken, options = {}) {
    if (!isValidUuid(groupId)) {
        throw new AppError(400, "INVALID_GROUP_ID", "Invalid group ID");
    }
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }
    if (typeof accessToken !== "string" || !accessToken.trim()) {
        throw new AppError(401, "USER_AUTH_REQUIRED", "User access token is required");
    }

    const rawToken = accessToken.replace(/^Bearer\s+/i, "").trim();
    if (!rawToken) {
        throw new AppError(401, "USER_AUTH_REQUIRED", "User access token is required");
    }

    return callGroupRpc(
        "CheckMembership",
        { group_id: normalizeUuid(groupId), user_id: normalizeUuid(userId) },
        rawToken,
        options
    );
}

export function closeGroupClient() {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
}
