import * as groupGrpcRepository
    from "./group.grpc.repository.js";

import { grpc } from "./grpc.config.js";


// ==========================================
// COMMON ERROR HANDLER
// ==========================================

function createGrpcError(message, code) {

    const error = new Error(message);

    error.code = code;

    return error;
}


// ==========================================
// UUID VALIDATION
// ==========================================

function validateUUID(value, fieldName) {

    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        typeof value !== "string" ||
        !uuidRegex.test(value)
    ) {
        throw createGrpcError(
            `Invalid ${fieldName}`,
            grpc.status.INVALID_ARGUMENT
        );
    }
}


// ==========================================
// 1. CHECK GROUP EXISTS
// ==========================================

export async function checkGroupExists(groupId) {

    validateUUID(groupId, "group ID");

    const group =
        await groupGrpcRepository.findGroupById(
            groupId
        );

    return {
        exists: Boolean(group)
    };
}


// ==========================================
// 2. CHECK MEMBERSHIP
// ==========================================

export async function checkMembership(
    groupId,
    userId
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    const membership =
        await groupGrpcRepository.findGroupMembership(
            groupId,
            userId
        );

    return {
        is_member: Boolean(membership),
        role: membership?.role ?? ""
    };
}


// ==========================================
// 3. CHECK GROUP PERMISSION
// ==========================================

export async function checkGroupPermission(
    groupId,
    userId,
    permission
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    if (
        typeof permission !== "string" ||
        !permission.trim()
    ) {
        throw createGrpcError(
            "Permission is required",
            grpc.status.INVALID_ARGUMENT
        );
    }

    const membership =
        await groupGrpcRepository.findGroupMembership(
            groupId,
            userId
        );

    if (!membership) {
        return {
            allowed: false
        };
    }

    const requestedPermission =
        permission.trim().toUpperCase();

    // Proposed group-level permission policy
    const rolePermissions = new Map([
        [
            "OWNER",
            [
                "MEDIA_UPLOAD",
                "MEDIA_VIEW",
                "MEDIA_DELETE"
            ]
        ],
        [
            "MEMBER",
            [
                "MEDIA_UPLOAD",
                "MEDIA_VIEW"
            ]
        ]
    ]);

    const permissions =
        rolePermissions.get(membership.role) ?? [];

    return {
        allowed: permissions.includes(
            requestedPermission
        )
    };
}


// ==========================================
// 4. GET STORAGE LIMIT
// ==========================================

export async function getStorageLimit(
    groupId,
    userId
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    let storage;

    try {

        storage =
            await groupGrpcRepository.getGroupStorage(
                groupId,
                userId
            );

    } catch (error) {

        if (error.message === "GROUP_NOT_FOUND") {
            throw createGrpcError(
                "Group not found or access denied",
                grpc.status.NOT_FOUND
            );
        }

        throw error;
    }

    if (!storage) {
        throw createGrpcError(
            "Storage information unavailable",
            grpc.status.UNAVAILABLE
        );
    }

    const response = {
        group_id: storage.group_id,
        usage_available: storage.usage_available === true
    };

    if (storage.limit_bytes != null) {
        response.limit_bytes =
            String(storage.limit_bytes);
    }

    if (storage.used_bytes != null) {
        response.used_bytes =
            String(storage.used_bytes);
    }

    if (storage.available_bytes != null) {
        response.available_bytes =
            String(storage.available_bytes);
    }

    if (storage.over_limit != null) {
        response.over_limit =
            storage.over_limit;
    }

    return response;
}


// ==========================================
// 5. CHECK FEATURE ENABLED
// ==========================================

export async function checkFeatureEnabled(
    groupId,
    userId,
    feature
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    if (
        typeof feature !== "string" ||
        !feature.trim()
    ) {
        throw createGrpcError(
            "Feature name is required",
            grpc.status.INVALID_ARGUMENT
        );
    }

    const membership =
        await groupGrpcRepository.findGroupMembership(
            groupId,
            userId
        );

    if (!membership) {
        throw createGrpcError(
            "Group access denied",
            grpc.status.PERMISSION_DENIED
        );
    }

    // Pending admin feature configuration
    throw createGrpcError(
        "Feature configuration is not available",
        grpc.status.UNIMPLEMENTED
    );
}


// ==========================================
// 6. GET GROUP RULES
// ==========================================

export async function getGroupRules(
    groupId,
    userId
) {

    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");

    const membership =
        await groupGrpcRepository.findGroupMembership(
            groupId,
            userId
        );

    if (!membership) {
        throw createGrpcError(
            "Group access denied",
            grpc.status.PERMISSION_DENIED
        );
    }

    // Pending admin rules configuration
    throw createGrpcError(
        "Group rules configuration is not available",
        grpc.status.UNIMPLEMENTED
    );
}