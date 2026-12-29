import fs from "node:fs";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_REGEX = /^[a-fA-F0-9]{64}$/;
const MAX_BATCH_SIZE = 100;

const ALLOWED_TLS_OVERRIDE_ENVS = new Set(["development", "test"]);
const RETRYABLE_GRPC_CODES = new Set([
    grpc.status.UNAVAILABLE,
    grpc.status.DEADLINE_EXCEEDED
]);
const DEFAULT_DEADLINE_MS = 5000;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 150;
const MAX_RETRY_DELAY_MS = 1000;

class AppError extends Error {
    constructor(statusCode, code, message, details = null) {
        super(message);
        this.name = "AppError";
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isValidUuid = (value) =>
    typeof value === "string" && UUID_REGEX.test(value.trim());

const normalizeUuid = (value) => value.trim().toLowerCase();

const isValidHex64Key = (value) =>
    typeof value === "string" && HEX64_REGEX.test(value.trim());

const verifyHex64Key = (receivedKey, expectedKey) => {
    if (!isValidHex64Key(receivedKey) || !isValidHex64Key(expectedKey)) {
        return false;
    }

    return timingSafeEqual(
        Buffer.from(receivedKey.trim(), "hex"),
        Buffer.from(expectedKey.trim(), "hex")
    );
};

const assertDistinctServiceKeys = (entries, createError = (msg) => new Error(msg)) => {
    const seen = new Map();

    for (const [envName, rawValue] of entries) {
        if (typeof rawValue !== "string" || !rawValue.trim()) {
            continue;
        }

        const normalized = rawValue.trim().toLowerCase();
        const existingName = seen.get(normalized);

        if (existingName) {
            throw createError(
                `Directional service keys ${existingName} and ${envName} must be distinct`
            );
        }

        seen.set(normalized, envName);
    }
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

    return { maxAttempts, retryDelayMs };
};

const getDeadlineMs = (overrideMs, envValue, fallback = DEFAULT_DEADLINE_MS) => {
    const raw = overrideMs ?? envValue ?? fallback;
    const parsed = Number(raw);

    if (!Number.isInteger(parsed) || parsed < 500 || parsed > 30000) {
        return fallback;
    }

    return parsed;
};

const createTlsClientConfig = ({
    host,
    port,
    caPathRaw,
    baseDir,
    tlsServerName = "",
    nodeEnv = "",
    errorCode = "GRPC_CONFIG_ERROR"
}) => {
    const normalizedEnv = (nodeEnv || "").trim().toLowerCase();
    const trimmedServerName = (tlsServerName || "").trim();

    if (trimmedServerName && !ALLOWED_TLS_OVERRIDE_ENVS.has(normalizedEnv)) {
        throw new AppError(
            500,
            errorCode,
            "TLS hostname override is not permitted outside development or test environments"
        );
    }

    if (!host?.trim() || !String(port ?? "").trim() || !caPathRaw?.trim()) {
        throw new AppError(
            500,
            errorCode,
            "gRPC service host, port, or CA certificate configuration is missing"
        );
    }

    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new AppError(500, errorCode, "Invalid gRPC service port");
    }

    const resolvedCaPath = path.isAbsolute(caPathRaw.trim())
        ? caPathRaw.trim()
        : path.resolve(baseDir, caPathRaw.trim());

    if (!fs.existsSync(resolvedCaPath)) {
        throw new AppError(500, errorCode, "gRPC CA certificate file not found");
    }

    const caCertificate = fs.readFileSync(resolvedCaPath);
    if (!caCertificate.toString("utf8").includes("-----BEGIN CERTIFICATE-----")) {
        throw new AppError(500, errorCode, "Invalid gRPC CA certificate");
    }

    let credentials;
    try {
        credentials = grpc.credentials.createSsl(caCertificate);
    } catch {
        throw new AppError(500, errorCode, "Invalid gRPC CA certificate");
    }

    const address = `${host.trim()}:${parsedPort}`;
    const signature = `${address}|${resolvedCaPath}|${trimmedServerName}`;
    const clientOptions = trimmedServerName
        ? {
            "grpc.ssl_target_name_override": trimmedServerName,
            "grpc.default_authority": trimmedServerName
        }
        : undefined;

    return { address, signature, credentials, clientOptions };
};

const loadProtoFile = (protoPath, loaderOptions = {}) => {
    if (!fs.existsSync(protoPath)) {
        throw new Error(`Proto file not found: ${protoPath}`);
    }

    const packageDefinition = protoLoader.loadSync(protoPath, {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true,
        ...loaderOptions
    });

    return grpc.loadPackageDefinition(packageDefinition);
};

const mapGrpcErrorToAppError = (targetLabel, prefix, error) => {
    if (error instanceof AppError) {
        return error;
    }

    switch (error?.code) {
        case grpc.status.UNAVAILABLE:
            return new AppError(503, `${prefix}_UNAVAILABLE`, `${targetLabel} service is currently unavailable`, {
                retryable: true,
                grpcCode: error.code
            });
        case grpc.status.DEADLINE_EXCEEDED:
            return new AppError(504, `${prefix}_TIMEOUT`, `${targetLabel} service request timed out`, {
                retryable: true,
                grpcCode: error.code
            });
        case grpc.status.UNAUTHENTICATED:
            return new AppError(401, `${prefix}_AUTHENTICATION_FAILED`, `${targetLabel} service authentication failed`, {
                retryable: false,
                grpcCode: error.code
            });
        case grpc.status.PERMISSION_DENIED:
            return new AppError(403, `${prefix}_PERMISSION_DENIED`, `${targetLabel} service denied this operation`, {
                retryable: false,
                grpcCode: error.code
            });
        case grpc.status.INVALID_ARGUMENT:
            return new AppError(400, `${prefix}_INVALID_ARGUMENT`, `${targetLabel} service rejected the request arguments`, {
                retryable: false,
                grpcCode: error.code
            });
        case grpc.status.NOT_FOUND:
            return new AppError(404, `${prefix}_NOT_FOUND`, `Requested ${targetLabel} resource was not found`, {
                retryable: false,
                grpcCode: error.code
            });
        case grpc.status.UNIMPLEMENTED:
            return new AppError(501, `${prefix}_UNIMPLEMENTED`, `Requested ${targetLabel} capability is not implemented`, {
                retryable: false,
                grpcCode: error.code
            });
        default:
            return new AppError(502, `${prefix}_REQUEST_FAILED`, `${targetLabel} service request failed`, {
                retryable: false,
                grpcCode: error?.code ?? null
            });
    }
};

const logGrpcClientEvent = ({
    service,
    targetService,
    requestId,
    rpcMethod,
    grpcStatus,
    attempt,
    startedAt
}) => {
    const level = grpcStatus === grpc.status.OK ? "info" : "warn";
    console[level](JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        service,
        targetService,
        requestId: requestId || "internal",
        rpcMethod,
        grpcStatus,
        attempt,
        responseTimeMs: Date.now() - startedAt
    }));
};

const logGrpcServerEvent = ({
    service,
    callerService,
    rpcMethod,
    requestId,
    grpcStatus,
    startedAt
}) => {
    const level = grpcStatus === grpc.status.OK ? "info" : "warn";
    console[level](JSON.stringify({
        timestamp: new Date().toISOString(),
        level,
        service,
        transport: "grpc",
        requestId: requestId || "unknown",
        callerService: callerService || "unknown",
        rpcMethod: rpcMethod || "unknown",
        grpcStatus,
        responseTimeMs: Date.now() - startedAt
    }));
};

export {
    AppError,
    MAX_BATCH_SIZE,
    MAX_RETRY_ATTEMPTS,
    MAX_RETRY_DELAY_MS,
    RETRYABLE_GRPC_CODES,
    sleep,
    isValidUuid,
    normalizeUuid,
    isValidHex64Key,
    verifyHex64Key,
    assertDistinctServiceKeys,
    resolveRetryConfig,
    getDeadlineMs,
    createTlsClientConfig,
    loadProtoFile,
    mapGrpcErrorToAppError,
    logGrpcClientEvent,
    logGrpcServerEvent
};
