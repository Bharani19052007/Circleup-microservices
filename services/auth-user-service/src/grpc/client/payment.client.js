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

const PROTO_PATH = path.join(__dirname, "payment.proto");

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
const paymentPackage = protoDescriptor.circleup.payment.v1;

const LIFECYCLE_STATUSES = new Set(["ACTIVE", "SUSPENDED", "DELETED"]);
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

const getPaymentClient = () => {
    const host = process.env.PAYMENT_SERVICE_HOST?.trim();
    const port = process.env.PAYMENT_SERVICE_PORT?.trim();
    const caPathRaw = process.env.PAYMENT_SERVICE_CA_PATH?.trim();
    const tlsServerName = process.env.PAYMENT_SERVICE_TLS_SERVER_NAME?.trim() || "";
    const nodeEnv = (process.env.NODE_ENV || "").trim().toLowerCase();

    if (tlsServerName && !ALLOWED_TLS_OVERRIDE_ENVS.has(nodeEnv)) {
        throw new AppError(
            500,
            "PAYMENT_CONFIG_ERROR",
            "TLS hostname override is not permitted outside development or test environments"
        );
    }

    if (!host || !port || !caPathRaw) {
        throw new AppError(
            500,
            "PAYMENT_CONFIG_ERROR",
            "Payment service connection configuration is missing"
        );
    }

    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new AppError(
            500,
            "PAYMENT_CONFIG_ERROR",
            "Invalid Payment service port"
        );
    }

    const resolvedCaPath = path.isAbsolute(caPathRaw)
        ? caPathRaw
        : path.resolve(__dirname, "../../../", caPathRaw);

    if (!fs.existsSync(resolvedCaPath)) {
        throw new AppError(
            500,
            "PAYMENT_CONFIG_ERROR",
            "Payment service CA certificate file not found"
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
            "PAYMENT_CONFIG_ERROR",
            "Invalid Payment service CA certificate"
        );
    }

    let credentials;
    try {
        credentials = grpc.credentials.createSsl(caCertificate);
    } catch {
        throw new AppError(
            500,
            "PAYMENT_CONFIG_ERROR",
            "Invalid Payment service CA certificate"
        );
    }

    const clientOptions = tlsServerName
        ? {
            "grpc.ssl_target_name_override": tlsServerName,
            "grpc.default_authority": tlsServerName
        }
        : undefined;

    cachedClient = new paymentPackage.PaymentService(
        address,
        credentials,
        clientOptions
    );
    cachedSignature = signature;

    return cachedClient;
};

const getDeadlineMs = (overrideMs) => {
    const raw = overrideMs ?? process.env.PAYMENT_SERVICE_DEADLINE_MS ?? DEFAULT_DEADLINE_MS;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 500 || parsed > 30000) {
        return DEFAULT_DEADLINE_MS;
    }
    return parsed;
};

const createMetadata = (requestId = null) => {
    const serviceKey = process.env.AUTH_TO_PAYMENT_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            "PAYMENT_CONFIG_ERROR",
            "Payment service authentication credentials are missing or invalid"
        );
    }

    assertDistinctServiceKeys(
        [
            ["AUTH_TO_PAYMENT_GRPC_KEY", serviceKey],
            ["PAYMENT_TO_AUTH_GRPC_KEY", process.env.PAYMENT_TO_AUTH_GRPC_KEY],
            ["AUTH_TO_EXPENSE_GRPC_KEY", process.env.AUTH_TO_EXPENSE_GRPC_KEY],
            ["EXPENSE_TO_AUTH_GRPC_KEY", process.env.EXPENSE_TO_AUTH_GRPC_KEY],
            ["AUTH_TO_GROUP_GRPC_KEY", process.env.AUTH_TO_GROUP_GRPC_KEY],
            ["GROUP_TO_AUTH_GRPC_KEY", process.env.GROUP_TO_AUTH_GRPC_KEY],
            ["MEDIA_TO_AUTH_GRPC_KEY", process.env.MEDIA_TO_AUTH_GRPC_KEY],
            ["MESSAGING_TO_AUTH_GRPC_KEY", process.env.MESSAGING_TO_AUTH_GRPC_KEY],
            ["AUTH_TO_MESSAGING_GRPC_KEY", process.env.AUTH_TO_MESSAGING_GRPC_KEY],
            ["AUTH_SERVICE_SECRET", process.env.AUTH_SERVICE_SECRET]
        ],
        (message) => new AppError(500, "PAYMENT_CONFIG_ERROR", message)
    );

    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "auth-user-service");
    metadata.set("x-service-key", serviceKey);

    if (typeof requestId === "string" && requestId.trim()) {
        metadata.set("x-request-id", requestId.trim());
    }

    return metadata;
};

const mapGrpcErrorToAppError = (error) => {
    if (error instanceof AppError) {
        return error;
    }

    switch (error?.code) {
        case grpc.status.UNAVAILABLE:
            return new AppError(503, "PAYMENT_UNAVAILABLE", "Payment service is currently unavailable", {
                retryable: true,
                grpcCode: error.code
            });
        case grpc.status.DEADLINE_EXCEEDED:
            return new AppError(504, "PAYMENT_TIMEOUT", "Payment service request timed out", {
                retryable: true,
                grpcCode: error.code
            });
        case grpc.status.UNAUTHENTICATED:
            return new AppError(401, "PAYMENT_AUTHENTICATION_FAILED", "Payment service authentication failed", {
                retryable: false,
                grpcCode: error.code
            });
        case grpc.status.PERMISSION_DENIED:
            return new AppError(403, "PAYMENT_PERMISSION_DENIED", "Payment service denied this operation", {
                retryable: false,
                grpcCode: error.code
            });
        case grpc.status.INVALID_ARGUMENT:
            return new AppError(400, "PAYMENT_INVALID_ARGUMENT", "Payment service rejected the request arguments", {
                retryable: false,
                grpcCode: error.code
            });
        case grpc.status.UNIMPLEMENTED:
            return new AppError(501, "PAYMENT_FEATURE_UNIMPLEMENTED", "Requested payment capability is not implemented", {
                retryable: false,
                grpcCode: error.code
            });
        default:
            return new AppError(502, "PAYMENT_REQUEST_FAILED", "Payment service request failed", {
                retryable: false,
                grpcCode: error?.code ?? null
            });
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

const invokeWithRetry = async (rpcMethod, invokeFn, requestId, options = {}) => {
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeFn();
            console.log(JSON.stringify({
                timestamp: new Date().toISOString(),
                level: "info",
                service: "auth-user-service",
                targetService: "payment-service",
                requestId,
                rpcMethod,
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
                targetService: "payment-service",
                requestId,
                rpcMethod,
                grpcStatus: error?.code ?? "ERROR",
                attempt,
                responseTimeMs: Date.now() - startedAt
            }));
            const shouldRetry = attempt < maxAttempts && RETRYABLE_GRPC_CODES.has(error?.code);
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

/**
 * Send a validated account lifecycle notification from Auth to Payment over TLS gRPC.
 * Service-only (no user JWT). Validates config fail-closed and logs sanitized metadata only.
 */
const notifyPaymentAccountLifecycle = async (event, options = {}) => {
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

    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : normalizeUuid(eventId);
    const client = getPaymentClient();
    const metadata = createMetadata(requestId);
    const deadlineMs = getDeadlineMs(options.deadlineMs);

    const request = {
        event_id: normalizeUuid(eventId),
        user_id: normalizeUuid(userId),
        status: rawStatus,
        account_version: String(accountVersion),
        occurred_at: new Date(occurredAtMs).toISOString()
    };

    return invokeWithRetry(
        "NotifyAccountLifecycle",
        () => new Promise((resolve, reject) => {
            client.NotifyAccountLifecycle(
                request,
                metadata,
                { deadline: new Date(Date.now() + deadlineMs) },
                (error, response) => (error ? reject(error) : resolve(response))
            );
        }),
        requestId,
        options
    );
};

/**
 * Verify whether a user still holds pending payment requests or refunds before deletion.
 * Service-only (no user JWT). Fails closed on invalid config or unreachable Payment Service.
 */
const checkUserHasPendingPayments = async (userId, groupId = null, options = {}) => {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }
    if (groupId !== null && groupId !== undefined && groupId !== "" && !isValidUuid(groupId)) {
        throw new AppError(400, "INVALID_GROUP_ID", "Invalid group ID");
    }

    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : normalizeUuid(userId);
    const client = getPaymentClient();
    const metadata = createMetadata(requestId);
    const deadlineMs = getDeadlineMs(options.deadlineMs);

    const request = {
        user_id: normalizeUuid(userId),
        group_id: groupId ? normalizeUuid(groupId) : ""
    };

    const response = await invokeWithRetry(
        "CheckUserHasPendingPayments",
        () => new Promise((resolve, reject) => {
            client.CheckUserHasPendingPayments(
                request,
                metadata,
                { deadline: new Date(Date.now() + deadlineMs) },
                (error, res) => (error ? reject(error) : resolve(res))
            );
        }),
        requestId,
        options
    );

    return {
        hasPending: Boolean(response?.has_pending),
        pendingRequestsCount: Number(response?.pending_requests_count ?? 0),
        pendingRefundsCount: Number(response?.pending_refunds_count ?? 0)
    };
};

const closePaymentClient = () => {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
};

export {
    notifyPaymentAccountLifecycle,
    checkUserHasPendingPayments,
    closePaymentClient,
    resolveRetryConfig,
    MAX_RETRY_ATTEMPTS,
    MAX_RETRY_DELAY_MS
};
