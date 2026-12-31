import { randomUUID, timingSafeEqual } from "node:crypto";
import grpc from "@grpc/grpc-js";

const getMetadataValue = (call, key) => {
    const values = call?.metadata?.get?.(key);

    if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") {
        return null;
    }

    return values[0].trim();
};

const verifyServiceKey = (receivedKey, expectedKey) => {
    if (
        typeof receivedKey !== "string" ||
        typeof expectedKey !== "string" ||
        !/^[a-fA-F0-9]{64}$/.test(receivedKey) ||
        !/^[a-fA-F0-9]{64}$/.test(expectedKey)
    ) {
        return false;
    }

    const receivedBuffer = Buffer.from(receivedKey, "hex");
    const expectedBuffer = Buffer.from(expectedKey, "hex");

    return timingSafeEqual(receivedBuffer, expectedBuffer);
};

const authenticateService = (call, serviceName, envKey) => {
    const receivedServiceName = getMetadataValue(call, "x-service-name");
    const receivedKey = getMetadataValue(call, "x-service-key");
    const expectedKey = process.env[envKey];

    if (receivedServiceName !== serviceName) {
        return false;
    }

    return verifyServiceKey(receivedKey, expectedKey);
};

const logGrpcEvent = (callerService, rpcMethod, requestId, statusCode, startedAt) => {
    console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        level: statusCode === grpc.status.OK ? "info" : "warn",
        service: "auth-user-service",
        transport: "grpc",
        requestId,
        callerService: callerService || "unknown",
        rpcMethod: rpcMethod || "unknown",
        grpcStatus: statusCode,
        responseTimeMs: Date.now() - startedAt
    }));
};

const inboundKeys = new Map([
    ["notification-service", "NOTIFICATION_TO_AUTH_GRPC_KEY"],
    ["expense-service", "EXPENSE_TO_AUTH_GRPC_KEY"],
    ["payment-service", "PAYMENT_TO_AUTH_GRPC_KEY"],
    ["group-service", "GROUP_TO_AUTH_GRPC_KEY"],
    ["media-service", "MEDIA_TO_AUTH_GRPC_KEY"],
    ["messaging-service", "MESSAGING_TO_AUTH_GRPC_KEY"]
]);

const createMultiServiceAuthMiddleware = (allowedServices) => {
    const allowed = new Set(allowedServices);

    return (handler) => {
        return (call, callback) => {
            const startedAt = Date.now();
            const requestId = getMetadataValue(call, "x-request-id") || randomUUID();
            const callerService = getMetadataValue(call, "x-service-name");
            const rpcMethod = call?.getPath?.() || handler?.name || "unknown";

            if (call && typeof call === "object") {
                call.requestId = requestId;
            }

            const wrappedCallback = (error, response) => {
                const statusCode = error?.code ?? grpc.status.OK;
                logGrpcEvent(callerService, rpcMethod, requestId, statusCode, startedAt);
                callback(error, response);
            };

            const envKey = callerService ? inboundKeys.get(callerService) : null;
            const authenticated = envKey
                ? authenticateService(call, callerService, envKey)
                : false;

            if (!authenticated) {
                return wrappedCallback({
                    code: grpc.status.UNAUTHENTICATED,
                    message: "Invalid service credentials"
                });
            }

            if (!allowed.has(callerService)) {
                return wrappedCallback({
                    code: grpc.status.PERMISSION_DENIED,
                    message: "Service is not allowed to call this method"
                });
            }

            handler(call, wrappedCallback);
        };
    };
};

const withGroupServiceAuth = createMultiServiceAuthMiddleware(["group-service"]);
const withMediaServiceAuth = createMultiServiceAuthMiddleware(["media-service"]);
const withMediaOrMessagingServiceAuth = createMultiServiceAuthMiddleware([
    "media-service", "messaging-service"
]);
const withGroupMediaOrMessagingServiceAuth = createMultiServiceAuthMiddleware([
    "group-service", "media-service", "messaging-service", "expense-service", "payment-service", "notification-service"
]);

export {
    withGroupServiceAuth,
    withMediaServiceAuth,
    withMediaOrMessagingServiceAuth,
    withGroupMediaOrMessagingServiceAuth
};
