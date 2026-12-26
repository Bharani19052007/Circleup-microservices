
import {
    grpc,
    getLocationClient
} from "./location.config.js";

import {
    findReusedKeyName,
    isValidHexKey
} from "./grpc.keys.js";

// Validate UUID
function validateUUID(value, fieldName) {

    const pattern =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        typeof value !== "string" ||
        !pattern.test(value)
    ) {
        throw new Error(`Invalid ${fieldName}`);
    }
}

// Create authentication metadata
function createMetadata(token, requireJWT = false) {

    const serviceKey =
        process.env.GROUP_TO_LOCATION_GRPC_KEY;

    if (!isValidHexKey(serviceKey)) {
        throw new Error(
            "GROUP_TO_LOCATION_GRPC_KEY must be a 64-character hexadecimal key"
        );
    }

    if (findReusedKeyName("GROUP_TO_LOCATION_GRPC_KEY", serviceKey) !== null) {
        throw new Error(
            "Use distinct service keys for each direction"
        );
    }

    const metadata = new grpc.Metadata();

    metadata.set(
        "x-service-name",
        "group-service"
    );

    metadata.set(
        "x-service-key",
        serviceKey
    );

    // JWT required only for read operations
    if (requireJWT) {

        if (
            typeof token !== "string" ||
            !token.trim()
        ) {
            throw new Error("User JWT is required");
        }

        const rawToken = token
            .replace(/^Bearer\s+/i, "")
            .trim();

        if (!rawToken || /[\s,]/.test(rawToken)) {
            throw new Error("User JWT is required");
        }

        metadata.set(
            "authorization",
            `Bearer ${rawToken}`
        );
    }

    return metadata;
}

// Common gRPC request function
async function callLocation(
    method,
    request,
    token = null,
    requireJWT = false
) {

    const metadata = createMetadata(
        token,
        requireJWT
    );

    const client = getLocationClient();

    const timeout = Number(
        process.env.LOCATION_GRPC_TIMEOUT_MS ||
        10000
    );

    if (!Number.isFinite(timeout) || timeout <= 0) {
        throw new Error("Invalid gRPC timeout");
    }

    return new Promise((resolve, reject) => {

        client[method](
            request,
            metadata,
            {
                deadline: new Date(
                    Date.now() + timeout
                )
            },
            (error, response) => {

                if (error) {
                    return reject(Object.assign(new Error("Location operation failed"), { code: error.code }));
                }

                resolve(response);
            }
        );
    });
}

// RPC 1: Get group live locations
export async function getGroupLiveLocations(
    groupId,
    userId,
    token
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    return callLocation(
        "getGroupLiveLocations",
        {
            group_id: groupId,
            user_id: userId
        },
        token,
        true
    );
}

// RPC 2: Get group pins
export async function getGroupPins(
    groupId,
    userId,
    token
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    return callLocation(
        "getGroupPins",
        {
            group_id: groupId,
            user_id: userId
        },
        token,
        true
    );
}

// RPC 3: Delete group location data
export async function deleteGroupLocationData(
    groupId
) {

    validateUUID(groupId, "group ID");

    return callLocation(
        "deleteGroupLocationData",
        {
            group_id: groupId
        }
    );
}

// RPC 4: Stop member location sharing
export async function stopMemberLocation(
    groupId,
    userId
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    return callLocation(
        "stopMemberLocation",
        {
            group_id: groupId,
            user_id: userId
        }
    );
}
