import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
    AppError,
    isValidUuid,
    normalizeUuid,
    isValidHex64Key,
    assertDistinctServiceKeys
} from "../../utils/errors.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(__dirname, "group.proto");

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
const groupPackage = protoDescriptor.circleup.group.v1;

const RETRYABLE_GRPC_CODES = new Set([
    grpc.status.UNAVAILABLE,
    grpc.status.DEADLINE_EXCEEDED
]);

const ALLOWED_TLS_OVERRIDE_ENVS = new Set(["development", "test"]);
const DEFAULT_DEADLINE_MS = 5000;
const DEFAULT_MAX_ATTEMPTS = 3;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 150;
const MAX_RETRY_DELAY_MS = 1000;

let cachedClient = null;
let cachedSignature = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getGroupClient = () => {
    const host = process.env.GROUP_SERVICE_HOST?.trim();
    const port = process.env.GROUP_SERVICE_PORT?.trim();
    const caPathRaw = process.env.GROUP_SERVICE_CA_PATH?.trim();
    const tlsServerName =
        process.env.GROUP_SERVICE_TLS_SERVER_NAME?.trim() || "";
    const nodeEnv = (process.env.NODE_ENV || "").trim().toLowerCase();

    if (
        tlsServerName &&
        !ALLOWED_TLS_OVERRIDE_ENVS.has(nodeEnv)
    ) {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "TLS hostname override is not permitted outside development or test environments"
        );
    }

    if (!host || !port || !caPathRaw) {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "Group service connection configuration is missing"
        );
    }

    const parsedPort = Number(port);

    if (
        !Number.isInteger(parsedPort) ||
        parsedPort < 1 ||
        parsedPort > 65535
    ) {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "Invalid Group service port"
        );
    }

    const resolvedCaPath = path.isAbsolute(caPathRaw)
        ? caPathRaw
        : path.resolve(__dirname, "../../../", caPathRaw);

    if (!fs.existsSync(resolvedCaPath)) {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "Group service CA certificate file not found"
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
            "GROUP_CONFIG_ERROR",
            "Invalid Group service CA certificate"
        );
    }

    let credentials;

    try {
        credentials = grpc.credentials.createSsl(caCertificate);
    } catch {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "Invalid Group service CA certificate"
        );
    }

    const clientOptions = tlsServerName
        ? {
            "grpc.ssl_target_name_override": tlsServerName,
            "grpc.default_authority": tlsServerName
        }
        : undefined;

    cachedClient = new groupPackage.GroupService(
        address,
        credentials,
        clientOptions
    );

    cachedSignature = signature;

    return cachedClient;
};

const getDeadlineMs = (overrideMs) => {
    const raw =
        overrideMs ??
        process.env.GROUP_SERVICE_DEADLINE_MS ??
        DEFAULT_DEADLINE_MS;

    const parsed = Number(raw);

    if (
        !Number.isInteger(parsed) ||
        parsed < 500 ||
        parsed > 30000
    ) {
        return DEFAULT_DEADLINE_MS;
    }

    return parsed;
};

const validateGroupId = (groupId) => {
    if (!isValidUuid(groupId)) {
        throw new AppError(
            400,
            "INVALID_GROUP_ID",
            "Invalid group ID"
        );
    }

    return normalizeUuid(groupId);
};

const validateUserContext = (userId, accessToken) => {
    if (!isValidUuid(userId)) {
        throw new AppError(
            400,
            "INVALID_USER_ID",
            "Invalid user ID"
        );
    }

    if (typeof accessToken !== "string") {
        throw new AppError(
            401,
            "USER_AUTH_REQUIRED",
            "User access token is required"
        );
    }

    const rawToken = accessToken
        .replace(/^Bearer\s+/i, "")
        .trim();

    if (!rawToken) {
        throw new AppError(
            401,
            "USER_AUTH_REQUIRED",
            "User access token is required"
        );
    }

    return {
        userId: normalizeUuid(userId),
        accessToken: rawToken
    };
};

const createMetadata = (accessToken = null, requestId = null) => {
    const serviceKey =
        process.env.AUTH_TO_GROUP_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            "GROUP_CONFIG_ERROR",
            "Group service authentication credentials are missing or invalid"
        );
    }

    assertDistinctServiceKeys(
        [
            ["AUTH_TO_GROUP_GRPC_KEY", serviceKey],
            ["GROUP_TO_AUTH_GRPC_KEY", process.env.GROUP_TO_AUTH_GRPC_KEY],
            ["MEDIA_TO_AUTH_GRPC_KEY", process.env.MEDIA_TO_AUTH_GRPC_KEY],
            ["AUTH_SERVICE_SECRET", process.env.AUTH_SERVICE_SECRET]
        ],
        (message) => new AppError(500, "GROUP_CONFIG_ERROR", message)
    );

    const metadata = new grpc.Metadata();

    metadata.set("x-service-name", "auth-user-service");
    metadata.set("x-service-key", serviceKey);

    if (typeof requestId === "string" && requestId.trim()) {
        metadata.set("x-request-id", requestId.trim());
    }

    if (accessToken) {
        metadata.set("authorization", `Bearer ${accessToken}`);
    }

    return metadata;
};

const mapGrpcErrorToAppError = (error) => {
    if (error instanceof AppError) {
        return error;
    }

    switch (error?.code) {
        case grpc.status.UNAVAILABLE:
            return new AppError(
                503,
                "GROUP_UNAVAILABLE",
                "Group service is currently unavailable",
                { retryable: true, grpcCode: error.code }
            );

        case grpc.status.DEADLINE_EXCEEDED:
            return new AppError(
                504,
                "GROUP_TIMEOUT",
                "Group service request timed out",
                { retryable: true, grpcCode: error.code }
            );

        case grpc.status.UNAUTHENTICATED:
            return new AppError(
                401,
                "GROUP_AUTHENTICATION_FAILED",
                "Group service authentication failed",
                { retryable: false, grpcCode: error.code }
            );

        case grpc.status.PERMISSION_DENIED:
            return new AppError(
                403,
                "GROUP_PERMISSION_DENIED",
                "Group service denied this operation",
                { retryable: false, grpcCode: error.code }
            );

        case grpc.status.INVALID_ARGUMENT:
            return new AppError(
                400,
                "GROUP_INVALID_ARGUMENT",
                "Group service rejected the request arguments",
                { retryable: false, grpcCode: error.code }
            );

        case grpc.status.NOT_FOUND:
            return new AppError(
                404,
                "GROUP_NOT_FOUND",
                "Requested group resource was not found",
                { retryable: false, grpcCode: error.code }
            );

        case grpc.status.UNIMPLEMENTED:
            return new AppError(
                501,
                "GROUP_FEATURE_UNIMPLEMENTED",
                "Requested group capability is not implemented",
                { retryable: false, grpcCode: error.code }
            );

        default:
            return new AppError(
                502,
                "GROUP_REQUEST_FAILED",
                "Group service request failed",
                { retryable: false, grpcCode: error?.code ?? null }
            );
    }
};

const invokeGroupRpcOnce = (client, method, request, metadata, deadlineMs) => {
    return new Promise((resolve, reject) => {
        client[method](
            request,
            metadata,
            {
                deadline: new Date(Date.now() + deadlineMs)
            },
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

const invokeGroupRpc = async (
    method,
    request,
    accessToken = null,
    options = {}
) => {
    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : null;
    const client = getGroupClient();
    const metadata = createMetadata(accessToken, requestId);
    const deadlineMs = getDeadlineMs(options.deadlineMs);
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeGroupRpcOnce(
                client,
                method,
                request,
                metadata,
                deadlineMs
            );

            console.log(JSON.stringify({
                timestamp: new Date().toISOString(),
                level: "info",
                service: "auth-user-service",
                targetService: "group-service",
                requestId: requestId || "internal",
                rpcMethod: method,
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
                targetService: "group-service",
                requestId: requestId || "internal",
                rpcMethod: method,
                grpcStatus: error?.code ?? "ERROR",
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

const checkGroupExists = async (groupId, options = {}) => {
    const request = {
        group_id: validateGroupId(groupId)
    };

    return invokeGroupRpc(
        "CheckGroupExists",
        request,
        null,
        options
    );
};

const checkMembership = async (
    groupId,
    userId,
    accessToken,
    options = {}
) => {
    const user = validateUserContext(userId, accessToken);

    const request = {
        group_id: validateGroupId(groupId),
        user_id: user.userId
    };

    return invokeGroupRpc(
        "CheckMembership",
        request,
        user.accessToken,
        options
    );
};

const checkGroupPermission = async (
    groupId,
    userId,
    permission,
    accessToken,
    options = {}
) => {
    const user = validateUserContext(userId, accessToken);

    if (typeof permission !== "string" || !permission.trim()) {
        throw new AppError(
            400,
            "INVALID_PERMISSION",
            "Permission is required"
        );
    }

    const request = {
        group_id: validateGroupId(groupId),
        user_id: user.userId,
        permission: permission.trim()
    };

    return invokeGroupRpc(
        "CheckGroupPermission",
        request,
        user.accessToken,
        options
    );
};

const getStorageLimit = async (
    groupId,
    userId,
    accessToken,
    options = {}
) => {
    const user = validateUserContext(userId, accessToken);

    const request = {
        group_id: validateGroupId(groupId),
        user_id: user.userId
    };

    return invokeGroupRpc(
        "GetStorageLimit",
        request,
        user.accessToken,
        options
    );
};

const checkFeatureEnabled = async (
    groupId,
    userId,
    feature,
    accessToken,
    options = {}
) => {
    const user = validateUserContext(userId, accessToken);

    if (typeof feature !== "string" || !feature.trim()) {
        throw new AppError(
            400,
            "INVALID_FEATURE",
            "Feature name is required"
        );
    }

    const request = {
        group_id: validateGroupId(groupId),
        user_id: user.userId,
        feature: feature.trim()
    };

    return invokeGroupRpc(
        "CheckFeatureEnabled",
        request,
        user.accessToken,
        options
    );
};

const getGroupRules = async (
    groupId,
    userId,
    accessToken,
    options = {}
) => {
    const user = validateUserContext(userId, accessToken);

    const request = {
        group_id: validateGroupId(groupId),
        user_id: user.userId
    };

    return invokeGroupRpc(
        "GetGroupRules",
        request,
        user.accessToken,
        options
    );
};

const LIFECYCLE_STATUSES = new Set(["ACTIVE", "SUSPENDED", "DELETED"]);

const notifyAccountLifecycle = async (event, options = {}) => {
    if (!event || typeof event !== "object") {
        throw new AppError(400, "INVALID_LIFECYCLE_EVENT", "Lifecycle event payload is required");
    }

    const eventId = event.event_id ?? event.eventId;
    const userId = event.user_id ?? event.userId;
    const rawStatus = typeof event.status === "string" ? event.status.trim().toUpperCase() : "";
    const accountVersion = Number(event.account_version ?? event.accountVersion);
    const occurredAtRaw = typeof (event.occurred_at ?? event.occurredAt) === "string"
        ? (event.occurred_at ?? event.occurredAt).trim()
        : "";
    const occurredAtMs = Date.parse(occurredAtRaw);

    if (!isValidUuid(eventId)) {
        throw new AppError(400, "INVALID_EVENT_ID", "Invalid lifecycle event ID");
    }
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }
    if (!LIFECYCLE_STATUSES.has(rawStatus)) {
        throw new AppError(400, "INVALID_LIFECYCLE_STATUS", "Invalid account lifecycle status");
    }
    if (!Number.isSafeInteger(accountVersion) || accountVersion < 1) {
        throw new AppError(400, "INVALID_ACCOUNT_VERSION", "Invalid account version");
    }
    if (!occurredAtRaw || !Number.isFinite(occurredAtMs)) {
        throw new AppError(400, "INVALID_OCCURRED_AT", "Invalid lifecycle timestamp");
    }

    return invokeGroupRpc(
        "NotifyAccountLifecycle",
        {
            event_id: normalizeUuid(eventId),
            user_id: normalizeUuid(userId),
            status: rawStatus,
            account_version: String(accountVersion),
            occurred_at: new Date(occurredAtMs).toISOString()
        },
        null,
        options
    );
};

const closeGroupClient = () => {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
};

export {
    checkGroupExists,
    checkMembership,
    checkGroupPermission,
    getStorageLimit,
    checkFeatureEnabled,
    getGroupRules,
    notifyAccountLifecycle,
    closeGroupClient,
    resolveRetryConfig,
    MAX_RETRY_ATTEMPTS,
    MAX_RETRY_DELAY_MS
};
