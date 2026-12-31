import { randomUUID } from "node:crypto";
import grpc from "@grpc/grpc-js";
import {
    isValidHex64Key,
    verifyHex64Key,
    assertDistinctServiceKeys,
    logGrpcServerEvent
} from "../utils/grpcUtils.js";

const GROUP_ALLOWED_METHODS = new Set([
    "/circleup.media.v1.MediaService/GetGroupStorageUsage",
    "/circleup.media.v1.MediaService/GetGroupMediaCount",
    "/circleup.media.v1.MediaService/GetGroupMediaSummary",
    "/circleup.media.v1.MediaService/GetMemberStorageUsage",
    "/circleup.media.v1.MediaService/GetGroupMedia",
    "/circleup.media.v1.MediaService/DeleteGroupMedia",
    "/circleup.media.v1.MediaService/GetGroupProfileMedia",
    "/circleup.media.v1.MediaService/UpdateGroupProfileMedia",
    "/circleup.media.v1.MediaService/DeleteGroupProfileMedia"
]);

const GATEWAY_ALLOWED_METHODS = new Set([
    "/circleup.media.v1.MediaService/GetGroupStorageUsage",
    "/circleup.media.v1.MediaService/GetGroupMediaCount",
    "/circleup.media.v1.MediaService/GetGroupMediaSummary",
    "/circleup.media.v1.MediaService/GetMemberStorageUsage",
    "/circleup.media.v1.MediaService/GetGroupMedia",
    "/circleup.media.v1.MediaService/GetGroupProfileMedia"
]);

const SERVICE_ALLOWLISTS = new Map([
    ["expense-service", new Set(["/circleup.media.v1.MediaService/GetGroupMedia"])],
    ["group-service", GROUP_ALLOWED_METHODS],
    ["api-gateway", GATEWAY_ALLOWED_METHODS]
]);

const getMetadataValue = (call, key) => {
    const values = call?.metadata?.get?.(key);

    if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") {
        return null;
    }

    return values[0].trim();
};

const validateMediaAuthConfig = (env = process.env) => {
    const groupKey = env.GROUP_TO_MEDIA_GRPC_KEY?.trim();
    const gatewayKey = env.GATEWAY_TO_MEDIA_GRPC_KEY?.trim();

    if (!isValidHex64Key(groupKey)) {
        throw new Error("GROUP_TO_MEDIA_GRPC_KEY is missing or invalid");
    }

    if (env.GATEWAY_TO_MEDIA_GRPC_KEY !== undefined && gatewayKey && !isValidHex64Key(gatewayKey)) {
        throw new Error("GATEWAY_TO_MEDIA_GRPC_KEY must be a valid 64-character hex key");
    }

    const expenseKey = env.EXPENSE_TO_MEDIA_GRPC_KEY?.trim();
    if (expenseKey && !isValidHex64Key(expenseKey)) throw new Error("Invalid EXPENSE_TO_MEDIA_GRPC_KEY");
    assertDistinctServiceKeys([
        ["EXPENSE_TO_MEDIA_GRPC_KEY", expenseKey],
        ["GROUP_TO_MEDIA_GRPC_KEY", groupKey],
        ["GATEWAY_TO_MEDIA_GRPC_KEY", gatewayKey],
        ["MEDIA_SERVICE_GRPC_KEY", env.MEDIA_SERVICE_GRPC_KEY],
        ["MEDIA_TO_AUTH_GRPC_KEY", env.MEDIA_TO_AUTH_GRPC_KEY]
    ]);

    return {
        expenseKey, groupKey,
        gatewayKey: gatewayKey || null
    };
};

const createMediaAuthMiddleware = (env = process.env) => {
    const getKeys = () => {
        const { groupKey, gatewayKey, expenseKey } = validateMediaAuthConfig(env);
        const keyMap = new Map([["group-service", groupKey]]);
        if (expenseKey) keyMap.set("expense-service", expenseKey);
        if (gatewayKey) {
            keyMap.set("api-gateway", gatewayKey);
        }
        return keyMap;
    };

    return (handler) => {
        return (call, callback) => {
            const startedAt = Date.now();
            const requestId = getMetadataValue(call, "x-request-id") || randomUUID();
            const serviceName = getMetadataValue(call, "x-service-name");
            const serviceKey = getMetadataValue(call, "x-service-key");
            const rpcMethod = call?.getPath?.() || handler?.name || "unknown";

            if (call && typeof call === "object") {
                call.requestId = requestId;
            }

            const wrappedCallback = (error, response) => {
                logGrpcServerEvent({
                    service: "media-service",
                    callerService: serviceName,
                    rpcMethod,
                    requestId,
                    grpcStatus: error?.code ?? grpc.status.OK,
                    startedAt
                });
                callback(error, response);
            };

            let keyMap;
            try {
                keyMap = getKeys();
            } catch {
                return wrappedCallback({
                    code: grpc.status.INTERNAL,
                    message: "Service authentication configuration error"
                });
            }

            const expectedKey = keyMap.get(serviceName);
            if (!expectedKey || !verifyHex64Key(serviceKey, expectedKey)) {
                return wrappedCallback({
                    code: grpc.status.UNAUTHENTICATED,
                    message: "Invalid service credentials"
                });
            }

            const allowlist = SERVICE_ALLOWLISTS.get(serviceName);
            if (!allowlist || !allowlist.has(rpcMethod)) {
                return wrappedCallback({
                    code: grpc.status.PERMISSION_DENIED,
                    message: "Service is not authorized to call this RPC method"
                });
            }

            return handler(call, wrappedCallback);
        };
    };
};

export {
    validateMediaAuthConfig,
    createMediaAuthMiddleware
};
