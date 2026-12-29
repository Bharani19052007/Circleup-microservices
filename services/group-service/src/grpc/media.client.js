import path from "node:path";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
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
const PROTO_PATH = path.resolve(__dirname, "../../../../proto/media.proto");

const grpcObject = loadProtoFile(PROTO_PATH);
const mediaProto = grpcObject.circleup?.media?.v1;

if (!mediaProto?.MediaService?.service) {
    throw new Error("MediaService definition not found in media.proto");
}

let cachedClient = null;
let cachedSignature = null;

function getMediaClient() {
    const tlsConfig = createTlsClientConfig({
        host: process.env.MEDIA_GRPC_HOST || "media-service",
        port: process.env.MEDIA_GRPC_PORT || "50054",
        caPathRaw: process.env.MEDIA_GRPC_CA_PATH,
        baseDir: SERVICE_DIR,
        tlsServerName: process.env.MEDIA_GRPC_TLS_SERVER_NAME,
        nodeEnv: process.env.NODE_ENV,
        errorCode: "MEDIA_CONFIG_ERROR"
    });

    if (cachedClient && cachedSignature === tlsConfig.signature) {
        return cachedClient;
    }

    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }

    cachedClient = new mediaProto.MediaService(
        tlsConfig.address,
        tlsConfig.credentials,
        tlsConfig.clientOptions
    );
    cachedSignature = tlsConfig.signature;
    return cachedClient;
}

function createMetadata(requestId = null) {
    const serviceKey = process.env.GROUP_TO_MEDIA_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            "MEDIA_CONFIG_ERROR",
            "GROUP_TO_MEDIA_GRPC_KEY is missing or invalid"
        );
    }

    assertDistinctServiceKeys(
        [
            ["GROUP_TO_MEDIA_GRPC_KEY", serviceKey],
            ["MEDIA_SERVICE_GRPC_KEY", process.env.MEDIA_SERVICE_GRPC_KEY],
            ["AUTH_TO_GROUP_GRPC_KEY", process.env.AUTH_TO_GROUP_GRPC_KEY],
            ["LOCATION_SERVICE_GRPC_KEY", process.env.LOCATION_SERVICE_GRPC_KEY],
            ["GROUP_TO_AUTH_GRPC_KEY", process.env.GROUP_TO_AUTH_GRPC_KEY],
            ["GROUP_TO_LOCATION_GRPC_KEY", process.env.GROUP_TO_LOCATION_GRPC_KEY]
        ],
        (message) => new AppError(500, "MEDIA_CONFIG_ERROR", message)
    );

    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "group-service");
    metadata.set("x-service-key", serviceKey);
    if (typeof requestId === "string" && requestId.trim()) {
        metadata.set("x-request-id", requestId.trim());
    }
    return metadata;
}

function validateId(value, fieldName) {
    if (!isValidUuid(value)) {
        throw new AppError(400, "INVALID_ARGUMENT", `Invalid ${fieldName}`);
    }
    return normalizeUuid(value);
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

async function callMedia(method, request, options = {}) {
    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : null;
    const metadata = createMetadata(requestId);
    const client = getMediaClient();
    const deadlineMs = getDeadlineMs(options.deadlineMs, process.env.MEDIA_GRPC_TIMEOUT_MS, 5000);
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeOnce(client, method, request, metadata, deadlineMs);
            logGrpcClientEvent({
                service: "group-service",
                targetService: "media-service",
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
                targetService: "media-service",
                requestId,
                rpcMethod: method,
                grpcStatus: error?.code ?? "ERROR",
                attempt,
                startedAt
            });

            const shouldRetry = attempt < maxAttempts && RETRYABLE_GRPC_CODES.has(error?.code);
            if (!shouldRetry) {
                throw mapGrpcErrorToAppError("Media", "MEDIA", error);
            }

            if (retryDelayMs > 0) {
                await sleep(retryDelayMs * attempt);
            }
        }
    }

    throw mapGrpcErrorToAppError("Media", "MEDIA", lastError);
}

export async function getGroupStorageUsage(groupId, options = {}) {
    return callMedia("GetGroupStorageUsage", { group_id: validateId(groupId, "group ID") }, options);
}

export async function getGroupMediaCount(groupId, options = {}) {
    return callMedia("GetGroupMediaCount", { group_id: validateId(groupId, "group ID") }, options);
}

export async function getGroupMediaSummary(groupId, options = {}) {
    return callMedia("GetGroupMediaSummary", { group_id: validateId(groupId, "group ID") }, options);
}

export async function getMemberStorageUsage(groupId, userId, options = {}) {
    return callMedia(
        "GetMemberStorageUsage",
        {
            group_id: validateId(groupId, "group ID"),
            user_id: validateId(userId, "user ID")
        },
        options
    );
}

export async function getGroupMedia(groupId, options = {}) {
    return callMedia("GetGroupMedia", { group_id: validateId(groupId, "group ID") }, options);
}

export async function deleteGroupMedia(groupId, options = {}) {
    return callMedia("DeleteGroupMedia", { group_id: validateId(groupId, "group ID") }, options);
}

export async function getGroupProfileMedia(groupId, options = {}) {
    return callMedia("GetGroupProfileMedia", { group_id: validateId(groupId, "group ID") }, options);
}

export async function updateGroupProfileMedia(groupId, mediaId, options = {}) {
    return callMedia(
        "UpdateGroupProfileMedia",
        {
            group_id: validateId(groupId, "group ID"),
            media_id: validateId(mediaId, "media ID")
        },
        options
    );
}

export async function deleteGroupProfileMedia(groupId, options = {}) {
    return callMedia("DeleteGroupProfileMedia", { group_id: validateId(groupId, "group ID") }, options);
}

export function closeMediaClient() {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
}
