import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import {
    AppError,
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

function validateUserContext(userId, accessToken) {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    if (typeof accessToken !== "string") {
        throw new AppError(401, "USER_AUTH_REQUIRED", "User access token is required");
    }

    const rawToken = accessToken.replace(/^Bearer\s+/i, "").trim();
    if (!rawToken) {
        throw new AppError(401, "USER_AUTH_REQUIRED", "User access token is required");
    }

    return {
        userId: normalizeUuid(userId),
        accessToken: rawToken
    };
}

function createServiceMetadata(accessToken = null, requestId = null) {
    const serviceKey = process.env.MEDIA_SERVICE_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "MEDIA_SERVICE_GRPC_KEY is missing or invalid"
        );
    }

    assertDistinctServiceKeys(
        [
            ["MEDIA_SERVICE_GRPC_KEY", serviceKey],
            ["GROUP_TO_MEDIA_GRPC_KEY", process.env.GROUP_TO_MEDIA_GRPC_KEY],
            ["MEDIA_TO_AUTH_GRPC_KEY", process.env.MEDIA_TO_AUTH_GRPC_KEY],
            ["GATEWAY_TO_MEDIA_GRPC_KEY", process.env.GATEWAY_TO_MEDIA_GRPC_KEY]
        ],
        (message) => new AppError(500, "GROUP_CONFIG_ERROR", message)
    );

    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "media-service");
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
    const metadata = createServiceMetadata(accessToken, requestId);
    const deadlineMs = getDeadlineMs(
        options.deadlineMs,
        process.env.GRPC_DEADLINE_MS ?? process.env.GROUP_GRPC_TIMEOUT_MS,
        5000
    );
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeOnce(client, method, request, metadata, deadlineMs);
            logGrpcClientEvent({
                service: "media-service",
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
                service: "media-service",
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

function validateGroupId(groupId) {
    if (!isValidUuid(groupId)) {
        throw new AppError(400, "INVALID_GROUP_ID", "Invalid group ID");
    }
    return normalizeUuid(groupId);
}

export async function checkGroupExists(groupId, options = {}) {
    return callGroupRpc(
        "CheckGroupExists",
        { group_id: validateGroupId(groupId) },
        null,
        options
    );
}

export async function checkMembership(groupId, userId, accessToken, options = {}) {
    const user = validateUserContext(userId, accessToken);
    return callGroupRpc(
        "CheckMembership",
        { group_id: validateGroupId(groupId), user_id: user.userId },
        user.accessToken,
        options
    );
}

export async function checkGroupPermission(groupId, userId, permission, accessToken, options = {}) {
    const user = validateUserContext(userId, accessToken);
    if (typeof permission !== "string" || !permission.trim()) {
        throw new AppError(400, "INVALID_PERMISSION", "Permission is required");
    }

    return callGroupRpc(
        "CheckGroupPermission",
        {
            group_id: validateGroupId(groupId),
            user_id: user.userId,
            permission: permission.trim()
        },
        user.accessToken,
        options
    );
}

export async function getStorageLimit(groupId, userId, accessToken, options = {}) {
    const user = validateUserContext(userId, accessToken);
    return callGroupRpc(
        "GetStorageLimit",
        { group_id: validateGroupId(groupId), user_id: user.userId },
        user.accessToken,
        options
    );
}

export async function checkFeatureEnabled(groupId, userId, feature, accessToken, options = {}) {
    const user = validateUserContext(userId, accessToken);
    if (typeof feature !== "string" || !feature.trim()) {
        throw new AppError(400, "INVALID_FEATURE", "Feature name is required");
    }

    return callGroupRpc(
        "CheckFeatureEnabled",
        {
            group_id: validateGroupId(groupId),
            user_id: user.userId,
            feature: feature.trim()
        },
        user.accessToken,
        options
    );
}

export async function getGroupRules(groupId, userId, accessToken, options = {}) {
    const user = validateUserContext(userId, accessToken);
    return callGroupRpc(
        "GetGroupRules",
        { group_id: validateGroupId(groupId), user_id: user.userId },
        user.accessToken,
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

export { createServiceMetadata };
