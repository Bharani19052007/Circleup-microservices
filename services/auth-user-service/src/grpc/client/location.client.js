import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
    AppError,
    isValidUuid,
    isValidHex64Key,
    assertDistinctServiceKeys
} from "../../utils/errors.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(__dirname, "location.proto");

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
const locationPackage = protoDescriptor.circleup.location.v1;

const ALLOWED_STOP_REASONS = new Set([
    "ACCOUNT_DELETION",
    "ACCOUNT_SUSPENSION"
]);

const RETRYABLE_GRPC_CODES = new Set([
    grpc.status.UNAVAILABLE,
    grpc.status.DEADLINE_EXCEEDED
]);

const DEFAULT_DEADLINE_MS = 5000;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 150;
const MAX_RETRY_DELAY_MS = 1000;

let cachedClient = null;
let cachedSignature = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getDeadlineMs = (overrideMs) => {
    const raw = overrideMs ?? process.env.LOCATION_SERVICE_DEADLINE_MS ?? DEFAULT_DEADLINE_MS;
    const parsed = Number(raw);

    if (!Number.isInteger(parsed) || parsed < 500 || parsed > 30000) {
        return DEFAULT_DEADLINE_MS;
    }

    return parsed;
};

const ALLOWED_TLS_OVERRIDE_ENVS = new Set(["development", "test"]);

const getLocationClient = () => {
    const host = process.env.LOCATION_SERVICE_HOST?.trim();
    const port = process.env.LOCATION_SERVICE_PORT?.trim();
    const caPathRaw = process.env.LOCATION_SERVICE_CA_PATH?.trim();
    const tlsServerName = process.env.LOCATION_SERVICE_TLS_SERVER_NAME?.trim() || "";
    const nodeEnv = (process.env.NODE_ENV || "").trim().toLowerCase();

    if (tlsServerName && !ALLOWED_TLS_OVERRIDE_ENVS.has(nodeEnv)) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "TLS hostname override is not permitted outside development or test environments"
        );
    }

    if (!host || !port) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Location service host or port is not configured"
        );
    }

    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Invalid Location service port configuration"
        );
    }

    if (!caPathRaw) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Location service CA certificate path is not configured"
        );
    }

    const resolvedCaPath = path.isAbsolute(caPathRaw)
        ? caPathRaw
        : path.resolve(__dirname, "../../../", caPathRaw);

    if (!fs.existsSync(resolvedCaPath)) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Location service CA certificate file not found"
        );
    }

    const address = `${host}:${parsedPort}`;
    const signature = `${address}|${resolvedCaPath}|${tlsServerName}`;

    if (cachedClient && cachedSignature === signature) {
        return cachedClient;
    }

    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }

    const caCertificate = fs.readFileSync(resolvedCaPath);
    if (!caCertificate.toString("utf8").includes("-----BEGIN CERTIFICATE-----")) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Invalid Location service CA certificate"
        );
    }

    let credentials;

    try {
        credentials = grpc.credentials.createSsl(caCertificate);
    } catch {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Invalid Location service CA certificate"
        );
    }
    const clientOptions = tlsServerName
        ? {
            "grpc.ssl_target_name_override": tlsServerName,
            "grpc.default_authority": tlsServerName
        }
        : undefined;

    cachedClient = new locationPackage.LocationService(
        address,
        credentials,
        clientOptions
    );
    cachedSignature = signature;

    return cachedClient;
};

const mapGrpcErrorToAppError = (error) => {
    if (error instanceof AppError) {
        return error;
    }

    switch (error?.code) {
        case grpc.status.UNAVAILABLE:
            return new AppError(
                503,
                "LOCATION_UNAVAILABLE",
                "Location service is currently unavailable",
                { retryable: true, grpcCode: error.code }
            );
        case grpc.status.DEADLINE_EXCEEDED:
            return new AppError(
                504,
                "LOCATION_TIMEOUT",
                "Location service request timed out",
                { retryable: true, grpcCode: error.code }
            );
        case grpc.status.UNAUTHENTICATED:
        case grpc.status.PERMISSION_DENIED:
            return new AppError(
                502,
                "LOCATION_AUTH_ERROR",
                "Location service authentication failed",
                { retryable: false, grpcCode: error.code }
            );
        case grpc.status.INVALID_ARGUMENT:
            return new AppError(
                400,
                "INVALID_USER_ID",
                "Location service rejected the request arguments",
                { retryable: false, grpcCode: error.code }
            );
        default:
            return new AppError(
                502,
                "LOCATION_CLEANUP_FAILED",
                "Location service cleanup failed",
                { retryable: false, grpcCode: error?.code ?? null }
            );
    }
};

const invokeStopLocationSharingOnce = (client, request, serviceSecret, deadlineMs, requestId = null) => {
    return new Promise((resolve, reject) => {
        const metadata = new grpc.Metadata();
        metadata.set("x-service-name", "auth-user-service");
        metadata.set("x-service-key", serviceSecret);
        if (typeof requestId === "string" && requestId.trim()) {
            metadata.set("x-request-id", requestId.trim());
        }

        const deadline = new Date(Date.now() + deadlineMs);

        client.StopUserLocationSharing(
            request,
            metadata,
            { deadline },
            (error, response) => {
                if (error) {
                    return reject(error);
                }

                resolve(response);
            }
        );
    });
};

const resolveRetryConfig = (options = {}) => {
    const rawMaxAttempts = options.maxAttempts;
    const maxAttempts =
        Number.isInteger(rawMaxAttempts) && rawMaxAttempts >= 1
            ? Math.min(rawMaxAttempts, MAX_RETRY_ATTEMPTS)
            : DEFAULT_MAX_ATTEMPTS;

    const rawRetryDelayMs = options.retryDelayMs;
    const retryDelayMs =
        Number.isInteger(rawRetryDelayMs) && rawRetryDelayMs >= 0
            ? Math.min(rawRetryDelayMs, MAX_RETRY_DELAY_MS)
            : RETRY_BASE_DELAY_MS;

    return {
        maxAttempts,
        retryDelayMs
    };
};

/**
 * Stop all active location-sharing sessions for a user via Location Service gRPC.
 */
const stopUserLocationSharing = async (userId, reason, options = {}) => {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid target user ID");
    }

    if (!ALLOWED_STOP_REASONS.has(reason)) {
        throw new AppError(
            400,
            "INVALID_STOP_REASON",
            "Unsupported location cleanup reason"
        );
    }

    const serviceSecret = process.env.AUTH_SERVICE_SECRET?.trim();
    if (!isValidHex64Key(serviceSecret)) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Location service credentials are missing or invalid"
        );
    }

    assertDistinctServiceKeys(
        [
            ["AUTH_SERVICE_SECRET", serviceSecret],
            ["GROUP_TO_AUTH_GRPC_KEY", process.env.GROUP_TO_AUTH_GRPC_KEY],
            ["MEDIA_TO_AUTH_GRPC_KEY", process.env.MEDIA_TO_AUTH_GRPC_KEY],
            ["AUTH_TO_GROUP_GRPC_KEY", process.env.AUTH_TO_GROUP_GRPC_KEY]
        ],
        (message) => new AppError(500, "LOCATION_CONFIG_ERROR", message)
    );

    const client = getLocationClient();
    const deadlineMs = getDeadlineMs(options.deadlineMs);
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    const request = {
        user_id: userId.trim(),
        scope: "ALL_SESSIONS",
        reason
    };

    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : null;

    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeStopLocationSharingOnce(
                client,
                request,
                serviceSecret,
                deadlineMs,
                requestId
            );

            if (!response || response.success !== true) {
                throw new AppError(
                    502,
                    "LOCATION_CLEANUP_FAILED",
                    response?.message || "Location service did not confirm cleanup",
                    { retryable: true }
                );
            }

            console.log(JSON.stringify({
                timestamp: new Date().toISOString(),
                level: "info",
                service: "auth-user-service",
                targetService: "location-service",
                requestId: requestId || "internal",
                rpcMethod: "StopUserLocationSharing",
                grpcStatus: grpc.status.OK,
                attempt,
                responseTimeMs: Date.now() - startedAt
            }));

            return response;
        } catch (error) {
            lastError = error;

            console.warn(JSON.stringify({
                timestamp: new Date().toISOString(),
                level: "warn",
                service: "auth-user-service",
                targetService: "location-service",
                requestId: requestId || "internal",
                rpcMethod: "StopUserLocationSharing",
                grpcStatus: error?.code ?? error?.codeName ?? "ERROR",
                attempt,
                responseTimeMs: Date.now() - startedAt
            }));

            const shouldRetry =
                attempt < maxAttempts && RETRYABLE_GRPC_CODES.has(error?.code);

            if (!shouldRetry) {
                throw mapGrpcErrorToAppError(error);
            }

            if (retryDelayMs > 0) {
                await sleep(retryDelayMs * attempt);
            }
        }
    }

    throw mapGrpcErrorToAppError(lastError);
};

const closeLocationClient = () => {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
};

export {
    stopUserLocationSharing,
    closeLocationClient,
    resolveRetryConfig,
    MAX_RETRY_ATTEMPTS,
    MAX_RETRY_DELAY_MS
};
