import "dotenv/config";
import { randomUUID } from "node:crypto";

import { grpc } from "./grpc.config.js";
import supabaseAuth from "../config/supabaseAuth.js";
import {
    isValidHex64Key,
    verifyHex64Key,
    assertDistinctServiceKeys
} from "../utils/grpcUtils.js";

const GROUP_ALL_METHODS = new Set([
    "/circleup.group.v1.GroupService/CheckGroupExists",
    "/circleup.group.v1.GroupService/CheckMembership",
    "/circleup.group.v1.GroupService/CheckGroupPermission",
    "/circleup.group.v1.GroupService/GetStorageLimit",
    "/circleup.group.v1.GroupService/CheckFeatureEnabled",
    "/circleup.group.v1.GroupService/GetGroupRules"
]);

const MESSAGING_ALLOWED_METHODS = new Set([
    "/circleup.group.v1.GroupService/CheckGroupExists",
    "/circleup.group.v1.GroupService/CheckMembership"
]);

const SERVICE_ALLOWLISTS = new Map([
    ["media-service", GROUP_ALL_METHODS],
    ["auth-user-service", GROUP_ALL_METHODS],
    ["location-service", new Set(["/circleup.group.v1.GroupService/CheckMembership"])],
    ["messaging-service", MESSAGING_ALLOWED_METHODS]
]);

function createGrpcError(message, code) {
    const error = new Error(message);
    error.code = code;
    return error;
}

function getMetadataValue(call, key) {
    const values = call?.metadata?.get?.(key);

    if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") {
        return null;
    }

    return values[0].trim();
}

export function validateGroupAuthConfig(env = process.env) {
    const mediaServiceKey = env.MEDIA_SERVICE_GRPC_KEY?.trim();
    const locationServiceKey = env.LOCATION_SERVICE_GRPC_KEY?.trim();
    const authServiceKey = env.AUTH_TO_GROUP_GRPC_KEY?.trim();
    const messagingServiceKey = env.MESSAGING_TO_GROUP_GRPC_KEY?.trim();
    const isProduction = ((env.NODE_ENV ?? process.env.NODE_ENV) || "").trim().toLowerCase() === "production";

    if (!isValidHex64Key(mediaServiceKey)) {
        throw new Error("MEDIA_SERVICE_GRPC_KEY is missing or invalid");
    }

    if (!isValidHex64Key(locationServiceKey)) {
        throw new Error("LOCATION_SERVICE_GRPC_KEY is missing or must be a valid 64-character hex key");
    }

    if (!isValidHex64Key(authServiceKey)) {
        throw new Error("AUTH_TO_GROUP_GRPC_KEY is missing or must be a valid 64-character hex key");
    }

    if ((isProduction || messagingServiceKey) && !isValidHex64Key(messagingServiceKey)) {
        throw new Error("MESSAGING_TO_GROUP_GRPC_KEY is missing or must be a valid 64-character hex key");
    }

    assertDistinctServiceKeys([
        ["MEDIA_SERVICE_GRPC_KEY", mediaServiceKey],
        ["LOCATION_SERVICE_GRPC_KEY", locationServiceKey],
        ["AUTH_TO_GROUP_GRPC_KEY", authServiceKey],
        ["MESSAGING_TO_GROUP_GRPC_KEY", messagingServiceKey],
        ["GROUP_TO_AUTH_GRPC_KEY", env.GROUP_TO_AUTH_GRPC_KEY],
        ["GROUP_TO_LOCATION_GRPC_KEY", env.GROUP_TO_LOCATION_GRPC_KEY],
        ["GROUP_TO_MEDIA_GRPC_KEY", env.GROUP_TO_MEDIA_GRPC_KEY]
    ]);

    return {
        mediaServiceKey,
        locationServiceKey: locationServiceKey || null,
        authServiceKey: authServiceKey || null,
        messagingServiceKey: messagingServiceKey || null
    };
}

export function createAuthenticateCall(env = process.env, authClient = supabaseAuth) {
    const keyMap = new Map();

    const refreshKeys = (targetEnv = env) => {
        const config = validateGroupAuthConfig(targetEnv);
        keyMap.clear();
        keyMap.set("media-service", config.mediaServiceKey);
        if (config.locationServiceKey) {
            keyMap.set("location-service", config.locationServiceKey);
        }
        if (config.authServiceKey) {
            keyMap.set("auth-user-service", config.authServiceKey);
        }
        if (config.messagingServiceKey) {
            keyMap.set("messaging-service", config.messagingServiceKey);
        }
    };

    refreshKeys(env);

    function authenticateService(call) {
        const serviceName = getMetadataValue(call, "x-service-name");
        const serviceKey = getMetadataValue(call, "x-service-key");
        const expectedKey = keyMap.get(serviceName);

        if (!expectedKey || !verifyHex64Key(serviceKey, expectedKey)) {
            throw createGrpcError(
                "Invalid service credentials",
                grpc.status.UNAUTHENTICATED
            );
        }

        const allowlist = SERVICE_ALLOWLISTS.get(serviceName);
        const methodPath = call?.getPath?.() || "";

        if (!allowlist || !allowlist.has(methodPath)) {
            throw createGrpcError(
                `${serviceName} is not authorized to call ${methodPath || "this RPC"}`,
                grpc.status.PERMISSION_DENIED
            );
        }

        return serviceName;
    }

    async function authenticateUser(call) {
        const authorization = getMetadataValue(call, "authorization");
        const match = authorization?.match(/^Bearer\s+(\S+)$/i);

        if (!match) {
            throw createGrpcError(
                "Access token is required",
                grpc.status.UNAUTHENTICATED
            );
        }

        const token = match[1];
        let result;

        try {
            result = await authClient.auth.getUser(token);
        } catch {
            throw createGrpcError(
                "Authentication service unavailable",
                grpc.status.UNAVAILABLE
            );
        }

        const { data, error } = result;

        if (error) {
            if (
                error.status === 429 ||
                error.status >= 500 ||
                error.name === "AuthRetryableFetchError"
            ) {
                throw createGrpcError(
                    "Authentication service unavailable",
                    grpc.status.UNAVAILABLE
                );
            }

            throw createGrpcError(
                "Invalid or expired access token",
                grpc.status.UNAUTHENTICATED
            );
        }

        if (!data?.user?.id) {
            throw createGrpcError(
                "Authenticated user not found",
                grpc.status.UNAUTHENTICATED
            );
        }

        return data.user.id;
    }

    return async function authenticateCall(call, requireUser = true) {
        const requestId = getMetadataValue(call, "x-request-id") || randomUUID();
        if (call && typeof call === "object") {
            call.requestId = requestId;
        }

        const service = authenticateService(call);

        if (!requireUser) {
            return {
                service,
                userId: null,
                requestId
            };
        }

        const userId = await authenticateUser(call);

        return {
            service,
            userId,
            requestId
        };
    };
}

let defaultAuthenticateCall = null;

export async function authenticateCall(call, requireUser = true) {
    if (!defaultAuthenticateCall) {
        defaultAuthenticateCall = createAuthenticateCall(process.env, supabaseAuth);
    }

    return defaultAuthenticateCall(call, requireUser);
}

export function resetDefaultGroupAuth() {
    defaultAuthenticateCall = null;
}
