import "dotenv/config";

import { grpc } from "./grpc.config.js";

import {
    assertDistinctHexKey,
    resolveAuthToGroupKey,
    verifyHexKey as verifyServiceKey
} from "./grpc.keys.js";

import supabaseAuth from "../config/supabaseAuth.js";


// ==========================================
// 1. LOAD INTERNAL SERVICE KEYS
// ==========================================

const mediaServiceKey = assertDistinctHexKey(
    "MEDIA_SERVICE_GRPC_KEY",
    process.env.MEDIA_SERVICE_GRPC_KEY,
    { required: true }
);

const locationServiceKey = assertDistinctHexKey(
    "LOCATION_SERVICE_GRPC_KEY",
    process.env.LOCATION_SERVICE_GRPC_KEY
);

const resolvedAuthKey = resolveAuthToGroupKey(process.env);

const authServiceKey = assertDistinctHexKey(
    "AUTH_TO_GROUP_GRPC_KEY",
    resolvedAuthKey.value
);

if (resolvedAuthKey.deprecated) {
    console.warn(
        "AUTH_SERVICE_GRPC_KEY is deprecated; migrate to AUTH_TO_GROUP_GRPC_KEY"
    );
}


// ==========================================
// 2. CREATE GRPC ERROR
// ==========================================

function createGrpcError(message, code) {

    const error = new Error(message);

    error.code = code;

    return error;
}


// ==========================================
// 3. READ GRPC METADATA
// ==========================================

function getMetadataValue(call, key) {

    const values = call.metadata.get(key);

    if (
        values.length !== 1 ||
        typeof values[0] !== "string"
    ) {
        return null;
    }

    return values[0];
}


// ==========================================
// 4. AUTHENTICATE INTERNAL MICROSERVICE
// ==========================================

function authenticateService(call) {

    const serviceName = getMetadataValue(
        call,
        "x-service-name"
    );

    const serviceKey = getMetadataValue(
        call,
        "x-service-key"
    );

    // Verify Media Service credentials
    const isMediaService =
        serviceName === "media-service" &&
        verifyServiceKey(
            serviceKey,
            mediaServiceKey
        );

    // Verify Location Service credentials
    const isLocationService =
        serviceName === "location-service" &&
        locationServiceKey &&
        verifyServiceKey(
            serviceKey,
            locationServiceKey
        );

    // Reject invalid service credentials
    const isAuthService =
        serviceName === "auth-user-service" &&
        verifyServiceKey(serviceKey, authServiceKey);

    if (!isMediaService && !isLocationService && !isAuthService) {

        throw createGrpcError(
            "Invalid service credentials",
            grpc.status.UNAUTHENTICATED
        );
    }

    // Restrict Location Service permissions
    if (serviceName === "location-service") {

        const allowedMethod =
            "/circleup.group.v1.GroupService/CheckMembership";

        if (call.getPath() !== allowedMethod) {

            throw createGrpcError(
                "Location Service may only check membership",
                grpc.status.PERMISSION_DENIED
            );
        }
    }

    if (isAuthService || isMediaService) {

        const authAllowedMethods = new Set([
            "CheckGroupExists",
            "CheckMembership",
            "CheckGroupPermission",
            "GetStorageLimit",
            "CheckFeatureEnabled",
            "GetGroupRules"
        ].map(method =>
            `/circleup.group.v1.GroupService/${method}`
        ));

        if (!authAllowedMethods.has(call.getPath())) {
            throw createGrpcError(
                "Service is not authorized for this method",
                grpc.status.PERMISSION_DENIED
            );
        }
    }

    return serviceName;
}


// ==========================================
// 6. AUTHENTICATE COMMON SUPABASE USER
// ==========================================

async function authenticateUser(call) {

    const authorization = getMetadataValue(
        call,
        "authorization"
    );

    const match =
        authorization?.match(/^Bearer\s+([^\s,]+)$/i);

    if (!match) {

        throw createGrpcError(
            "Access token is required",
            grpc.status.UNAUTHENTICATED
        );
    }

    const token = match[1];

    let result;

    try {

        // Verify JWT using common Auth project
        result = await supabaseAuth.auth.getUser(token);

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


// ==========================================
// 7. MAIN GRPC AUTHENTICATION FUNCTION
// ==========================================

export async function authenticateCall(
    call,
    requireUser = true
) {

    // Verify internal microservice
    const service = authenticateService(call);

    // Service-only authentication
    if (!requireUser) {

        return {
            service,
            userId: null
        };
    }

    // Verify authenticated user
    const userId = await authenticateUser(call);

    return {
        service,
        userId
    };
}