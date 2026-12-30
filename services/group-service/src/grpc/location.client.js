import { grpc, getLocationClient, closeLocationClient } from "./location.config.js";
import {
    AppError,
    RETRYABLE_GRPC_CODES,
    sleep,
    isValidUuid,
    normalizeUuid,
    isValidHex64Key,
    assertDistinctServiceKeys,
    resolveRetryConfig,
    getDeadlineMs,
    mapGrpcErrorToAppError,
    logGrpcClientEvent
} from "../utils/grpcUtils.js";

import {
    findReusedKeyName
} from "./grpc.keys.js";
function validateUUID(value, fieldName) {
    if (!isValidUuid(value)) {
        throw new AppError(400, "INVALID_ARGUMENT", `Invalid ${fieldName}`);
    }
    return normalizeUuid(value);
}

function createMetadata(token, requireJWT = false, requestId = null) {
    const serviceKey = process.env.GROUP_TO_LOCATION_GRPC_KEY?.trim();

    if (!isValidHex64Key(serviceKey)) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "GROUP_TO_LOCATION_GRPC_KEY must be a 64-character hexadecimal key"
        );
    }

    if (findReusedKeyName("GROUP_TO_LOCATION_GRPC_KEY", serviceKey) !== null) {
        throw new AppError(
            500,
            "LOCATION_CONFIG_ERROR",
            "Use distinct service keys for each direction"
        );
    }

    assertDistinctServiceKeys(
        [
            ["GROUP_TO_LOCATION_GRPC_KEY", serviceKey],
            ["LOCATION_SERVICE_GRPC_KEY", process.env.LOCATION_SERVICE_GRPC_KEY],
            ["MEDIA_SERVICE_GRPC_KEY", process.env.MEDIA_SERVICE_GRPC_KEY],
            ["AUTH_TO_GROUP_GRPC_KEY", process.env.AUTH_TO_GROUP_GRPC_KEY],
            ["MESSAGING_TO_GROUP_GRPC_KEY", process.env.MESSAGING_TO_GROUP_GRPC_KEY],
            ["GROUP_TO_AUTH_GRPC_KEY", process.env.GROUP_TO_AUTH_GRPC_KEY],
            ["GROUP_TO_MEDIA_GRPC_KEY", process.env.GROUP_TO_MEDIA_GRPC_KEY]
        ],
        () => new AppError(500, "LOCATION_CONFIG_ERROR", "Use distinct service keys for each direction")
    );

    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "group-service");
    metadata.set("x-service-key", serviceKey);

    if (typeof requestId === "string" && requestId.trim()) {
        metadata.set("x-request-id", requestId.trim());
    }

    if (requireJWT) {
        if (typeof token !== "string" || !token.trim()) {
            throw new AppError(401, "USER_AUTH_REQUIRED", "User JWT is required");
        }

        const rawToken = token.replace(/^Bearer\s+/i, "").trim();
        if (!rawToken || /[\s,]/.test(rawToken)) {
            throw new AppError(401, "USER_AUTH_REQUIRED", "User JWT is required");
        }

        metadata.set("authorization", `Bearer ${rawToken}`);
    }

    return metadata;
}

function invokeOnce(client, method, request, metadata, deadlineMs) {
    return new Promise((resolve, reject) => {
        client[method](
            request,
            metadata,
            { deadline: new Date(Date.now() + deadlineMs) },
            (error, response) => (error ? reject(error) : resolve(response))
        );
    });
}

async function callLocation(method, request, token = null, requireJWT = false, options = {}) {
    const requestId = typeof options.requestId === "string" && options.requestId.trim()
        ? options.requestId.trim()
        : null;
    const metadata = createMetadata(token, requireJWT, requestId);
    const client = getLocationClient();
    const deadlineMs = getDeadlineMs(options.deadlineMs, process.env.LOCATION_GRPC_TIMEOUT_MS, 10000);
    const { maxAttempts, retryDelayMs } = resolveRetryConfig(options);

    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const startedAt = Date.now();
        try {
            const response = await invokeOnce(client, method, request, metadata, deadlineMs);
            logGrpcClientEvent({
                service: "group-service",
                targetService: "location-service",
                requestId,
                rpcMethod: method,
                grpcStatus: grpc.status.OK,
                attempt,
                startedAt
            });
            return response;
        } catch (error) {
            lastError = error;
            logGrpcClientEvent({
                service: "group-service",
                targetService: "location-service",
                requestId,
                rpcMethod: method,
                grpcStatus: error?.code ?? "ERROR",
                attempt,
                startedAt
            });

            const shouldRetry = attempt < maxAttempts && RETRYABLE_GRPC_CODES.has(error?.code);
            if (!shouldRetry) {
                throw mapGrpcErrorToAppError("Location", "LOCATION", error);
            }

            if (retryDelayMs > 0) {
                await sleep(retryDelayMs * attempt);
            }
        }
    }

    throw mapGrpcErrorToAppError("Location", "LOCATION", lastError);
}

export async function getGroupLiveLocations(groupId, userId, token, options = {}) {
    return callLocation(
        "getGroupLiveLocations",
        {
            group_id: validateUUID(groupId, "group ID"),
            user_id: validateUUID(userId, "user ID")
        },
        token,
        true,
        options
    );
}

export async function getGroupPins(groupId, userId, token, options = {}) {
    return callLocation(
        "getGroupPins",
        {
            group_id: validateUUID(groupId, "group ID"),
            user_id: validateUUID(userId, "user ID")
        },
        token,
        true,
        options
    );
}

export async function deleteGroupLocationData(groupId, options = {}) {
    return callLocation(
        "deleteGroupLocationData",
        { group_id: validateUUID(groupId, "group ID") },
        null,
        false,
        options
    );
}

export async function stopMemberLocation(groupId, userId, options = {}) {
    const payload = {
        group_id: validateUUID(groupId, "group ID"),
        user_id: validateUUID(userId, "user ID")
    };
    if (options.membershipId !== undefined && options.membershipId !== null && options.membershipId !== "") {
        payload.membership_id = validateUUID(options.membershipId, "membership ID");
    }
    return callLocation(
        "stopMemberLocation",
        payload,
        null,
        false,
        options
    );
}

export { closeLocationClient };
