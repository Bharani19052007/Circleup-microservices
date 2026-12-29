import fs from "node:fs";
import path from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";
import { AppError, isValidUuid, normalizeUuid } from "./errors.js";

const HEX64_REGEX = /^[a-fA-F0-9]{64}$/;
const ALLOWED_TLS_OVERRIDE_ENVS = new Set(["development", "test"]);
export const MAX_RETRY_ATTEMPTS = 3;
export const MAX_RETRY_DELAY_MS = 1000;
export const RETRYABLE_GRPC_CODES = new Set([
    grpc.status.UNAVAILABLE,
    grpc.status.DEADLINE_EXCEEDED
]);

const DEFAULT_DEADLINE_MS = 5000;
const DEFAULT_MAX_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 150;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const isValidHex64Key = (value) =>
    typeof value === "string" && HEX64_REGEX.test(value.trim());

export const assertDistinctServiceKeys = (entries, createError = (msg) => new Error(msg)) => {
    const seen = new Map();
    for (const [envName, rawValue] of entries) {
        if (typeof rawValue !== "string" || !rawValue.trim()) {
            continue;
        }
        const normalized = rawValue.trim().toLowerCase();
        const existingName = seen.get(normalized);
        if (existingName) {
            throw createError(`Directional service keys ${existingName} and ${envName} must be distinct`);
        }
        seen.set(normalized, envName);
    }
};

export const resolveRetryConfig = (options = {}) => {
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

export const getDeadlineMs = (overrideMs, envValue, fallback = DEFAULT_DEADLINE_MS) => {
    const raw = overrideMs ?? envValue ?? fallback;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 500 || parsed > 30000) {
        return fallback;
    }
    return parsed;
};

export const createTlsClientConfig = ({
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

export const loadProtoFile = (protoPath, loaderOptions = {}) => {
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

export const mapGrpcErrorToAppError = (targetLabel, prefix, error) => {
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
        default:
            return new AppError(502, `${prefix}_REQUEST_FAILED`, `${targetLabel} service request failed`, {
                retryable: false,
                grpcCode: error?.code ?? null
            });
    }
};

export const logGrpcClientEvent = ({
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

export { isValidUuid, normalizeUuid };
