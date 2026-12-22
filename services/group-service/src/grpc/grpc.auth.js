import "dotenv/config";

import { timingSafeEqual } from "node:crypto";

import { grpc } from "./grpc.config.js";

import supabase from "../config/supabase.js";


// ==========================================
// 1. LOAD INTERNAL SERVICE KEY
// ==========================================

const mediaServiceKey =
    process.env.MEDIA_SERVICE_GRPC_KEY;

if (
    !mediaServiceKey ||
    !/^[a-fA-F0-9]{64}$/.test(mediaServiceKey)
) {
    throw new Error(
        "MEDIA_SERVICE_GRPC_KEY is missing or invalid"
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

    return values[0].trim();
}


// ==========================================
// 4. SECURELY COMPARE SERVICE KEYS
// ==========================================

function verifyServiceKey(receivedKey, expectedKey) {

    if (
        !receivedKey ||
        !/^[a-fA-F0-9]{64}$/.test(receivedKey)
    ) {
        return false;
    }

    const receivedBuffer =
        Buffer.from(receivedKey, "hex");

    const expectedBuffer =
        Buffer.from(expectedKey, "hex");

    return timingSafeEqual(
        receivedBuffer,
        expectedBuffer
    );
}


// ==========================================
// 5. AUTHENTICATE INTERNAL MICROSERVICE
// ==========================================

// ==========================================
// 5. AUTHENTICATE INTERNAL MICROSERVICE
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
    if (!isMediaService && !isLocationService) {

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

    return serviceName;
}


// ==========================================
// 6. AUTHENTICATE SUPABASE USER
// ==========================================

async function authenticateUser(call) {

    const authorization = getMetadataValue(
        call,
        "authorization"
    );

    const match =
        authorization?.match(/^Bearer\s+(\S+)$/i);

    if (!match) {

        throw createGrpcError(
            "Access token is required",
            grpc.status.UNAUTHENTICATED
        );
    }

    const token = match[1];

    let result;

    try {

        result = await supabase.auth.getUser(token);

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
const locationServiceKey =
    process.env.LOCATION_SERVICE_GRPC_KEY;

if (
    locationServiceKey !== undefined &&
    (
        !/^[a-fA-F0-9]{64}$/.test(locationServiceKey) ||
        verifyServiceKey(
            locationServiceKey,
            mediaServiceKey
        )
    )
) {
    throw new Error(
        "LOCATION_SERVICE_GRPC_KEY must be a distinct 64-character hex key"
    );
}