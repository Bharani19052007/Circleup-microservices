import path from "node:path";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import {
    AppError,
    MAX_BATCH_SIZE,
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
const PROTO_PATH = path.resolve(__dirname, "../../../../proto/auth.proto");

const grpcObject = loadProtoFile(PROTO_PATH, { defaults: false });
const authProto = grpcObject.circleup?.auth?.v1;

if (!authProto?.AuthService?.service) {
    throw new Error("AuthService definition not found in auth.proto");
}

let cachedClient = null;
let cachedSignature = null;

function getAuthClient() {
    const tlsConfig = createTlsClientConfig({
        host: process.env.AUTH_GRPC_HOST || "auth-user-service",
        port: process.env.AUTH_GRPC_PORT || "50051",
        caPathRaw: process.env.AUTH_GRPC_CA_PATH,
        baseDir: SERVICE_DIR,
        tlsServerName: process.env.AUTH_GRPC_TLS_SERVER_NAME,
        nodeEnv: process.env.NODE_ENV,
        errorCode: "AUTH_CONFIG_ERROR"
    });

    if (cachedClient && cachedSignature === tlsConfig.signature) {
        return cachedClient;
    }

    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }

    cachedClient = new authProto.AuthService(
        tlsConfig.address,
        tlsConfig.credentials,
        tlsConfig.clientOptions
    );
    cachedSignature = tlsConfig.signature;
    return cachedClient;
}

function createMetadata(requestId = null) {
    const serviceKey = process.env.GROUP_TO_AUTH_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            "AUTH_CONFIG_ERROR",
            "GROUP_TO_AUTH_GRPC_KEY is missing or invalid"
        );
    }

    assertDistinctServiceKeys(
        [
            ["GROUP_TO_AUTH_GRPC_KEY", serviceKey],
            ["AUTH_TO_GROUP_GRPC_KEY", process.env.AUTH_TO_GROUP_GRPC_KEY],
            ["MEDIA_SERVICE_GRPC_KEY", process.env.MEDIA_SERVICE_GRPC_KEY],
            ["LOCATION_SERVICE_GRPC_KEY", process.env.LOCATION_SERVICE_GRPC_KEY],
            ["GROUP_TO_LOCATION_GRPC_KEY", process.env.GROUP_TO_LOCATION_GRPC_KEY],
            ["GROUP_TO_MEDIA_GRPC_KEY", process.env.GROUP_TO_MEDIA_GRPC_KEY]
        ],
        (message) => new AppError(500, "AUTH_CONFIG_ERROR", message)
    );

    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "group-service");
    metadata.set("x-service-key", serviceKey);
    if (typeof requestId === "string" && requestId.trim()) {
        metadata.set("x-request-id", requestId.trim());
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

async function callAuth(method, request, options = {}) {
    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : null;
    const metadata = createMetadata(requestId);
    const client = getAuthClient();
    const deadlineMs = getDeadlineMs(options.deadlineMs, process.env.AUTH_GRPC_TIMEOUT_MS, 5000);
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeOnce(client, method, request, metadata, deadlineMs);
            logGrpcClientEvent({
                service: "group-service",
                targetService: "auth-user-service",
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
                service: "group-service",
                targetService: "auth-user-service",
                requestId,
                rpcMethod: method,
                grpcStatus: error?.code ?? "ERROR",
                attempt,
                startedAt
            });

            const shouldRetry = attempt < maxAttempts && RETRYABLE_GRPC_CODES.has(error?.code);
            if (!shouldRetry) {
                throw mapGrpcErrorToAppError("Auth", "AUTH", error);
            }

            if (retryDelayMs > 0) {
                await sleep(retryDelayMs * attempt);
            }
        }
    }

    throw mapGrpcErrorToAppError("Auth", "AUTH", lastError);
}

export async function getUserProfile(userId, options = {}) {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    return callAuth(
        "GetUserProfile",
        { user_id: normalizeUuid(userId) },
        options
    );
}

export async function getUsersByIds(userIds, options = {}) {
    if (!Array.isArray(userIds) || userIds.length === 0) {
        throw new AppError(400, "INVALID_USER_ID", "At least one user ID is required");
    }

    if (userIds.length > MAX_BATCH_SIZE) {
        throw new AppError(
            400,
            "INVALID_BATCH_SIZE",
            `A maximum of ${MAX_BATCH_SIZE} user IDs may be requested at once`
        );
    }

    const normalizedIds = [];
    const seen = new Set();
    for (const rawId of userIds) {
        if (!isValidUuid(rawId)) {
            throw new AppError(400, "INVALID_USER_ID", "All user IDs must be valid UUIDs");
        }
        const normalized = normalizeUuid(rawId);
        if (!seen.has(normalized)) {
            seen.add(normalized);
            normalizedIds.push(normalized);
        }
    }

    const response = await callAuth(
        "GetUsersByIds",
        { user_ids: normalizedIds },
        options
    );
    return {
        ...response,
        profiles: Array.isArray(response?.profiles) ? response.profiles : []
    };
}

export async function checkUserStatus(userId, options = {}) {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    return callAuth(
        "CheckUserStatus",
        { user_id: normalizeUuid(userId) },
        options
    );
}

export function closeAuthClient() {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
}
