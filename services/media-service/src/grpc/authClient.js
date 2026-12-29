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
const PROTO_PATH = path.join(__dirname, "../proto/auth.proto");

const grpcObject = loadProtoFile(PROTO_PATH);
const authProto = grpcObject.circleup?.auth?.v1;

if (!authProto?.AuthService?.service) {
    throw new Error("AuthService definition not found in auth.proto");
}

let cachedClient = null;
let cachedSignature = null;

function getAuthClient() {
    if (process.env.AUTH_GRPC_TLS_ENABLED === "false") {
        throw new AppError(
            500,
            "AUTH_CONFIG_ERROR",
            "AUTH_GRPC_TLS_ENABLED cannot be disabled; Auth gRPC requires TLS"
        );
    }

    const tlsConfig = createTlsClientConfig({
        host: process.env.AUTH_GRPC_HOST || "auth-user-service",
        port: process.env.AUTH_GRPC_PORT || "50051",
        caPathRaw: process.env.AUTH_GRPC_CA_PATH || "./certs/circleup-ca.pem",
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
    const serviceKey = process.env.MEDIA_TO_AUTH_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            "AUTH_CONFIG_ERROR",
            "MEDIA_TO_AUTH_GRPC_KEY is missing or invalid"
        );
    }

    assertDistinctServiceKeys(
        [
            ["MEDIA_TO_AUTH_GRPC_KEY", serviceKey],
            ["GROUP_TO_MEDIA_GRPC_KEY", process.env.GROUP_TO_MEDIA_GRPC_KEY],
            ["MEDIA_SERVICE_GRPC_KEY", process.env.MEDIA_SERVICE_GRPC_KEY],
            ["GATEWAY_TO_MEDIA_GRPC_KEY", process.env.GATEWAY_TO_MEDIA_GRPC_KEY]
        ],
        (message) => new AppError(500, "AUTH_CONFIG_ERROR", message)
    );

    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "media-service");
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
    const client = getAuthClient();
    const metadata = createMetadata(requestId);
    const deadlineMs = getDeadlineMs(options.deadlineMs, process.env.AUTH_GRPC_TIMEOUT_MS, 5000);
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeOnce(client, method, request, metadata, deadlineMs);
            logGrpcClientEvent({
                service: "media-service",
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
                service: "media-service",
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

export async function getUserDetails(userId, options = {}) {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    return callAuth("GetUserDetails", { user_id: normalizeUuid(userId) }, options);
}

export async function checkUserStatus(userId, options = {}) {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    return callAuth("CheckUserStatus", { user_id: normalizeUuid(userId) }, options);
}

export function closeAuthClient() {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
}
