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
        role: membership?.role ?? "",
        ...(typeof membership?.id === "string" && membership.id ? { membership_id: membership.id } : {})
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

const featureKey = /^[A-Z][A-Z0-9_]{0,63}$/;

export async function checkFeatureEnabled(groupId, userId, feature) {
    const name = typeof feature === "string" ? feature.trim() : "";
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(name)) {
        throw createGrpcError("Invalid feature name", grpc.status.INVALID_ARGUMENT);
    }
    const { features } = await getGroupRules(groupId, userId);
    return { enabled: features[name.toUpperCase()] === true };
}

// Migration 013 checks membership and reads both limits in one database call.
export async function getGroupRules(groupId, userId) {
    validateUUID(groupId, "group ID");
    validateUUID(userId, "user ID");
    const row = await groupGrpcRepository.getGroupRules(groupId, userId);
    if (row === null) {
        throw createGrpcError("Group access denied", grpc.status.PERMISSION_DENIED);
    }
    if (row?.group_id !== groupId.toLowerCase() ||
        !row.features || typeof row.features !== "object" || Array.isArray(row.features)) {
        throw new Error("Invalid group rules response");
    }
    const features = Object.create(null);
    for (const [key, value] of Object.entries(row.features)) {
        if (!featureKey.test(key) || typeof value !== "boolean") {
            throw new Error("Invalid group feature");
        }
        features[key] = value;
    }
    const result = { group_id: row.group_id, features };
    for (const field of ["max_image_bytes", "limit_bytes"]) {
        const value = row[field];
        if (value == null) continue;
        if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(value) ||
            BigInt(value) > 9223372036854775807n || (field === "max_image_bytes" && value === "0")) {
            throw new Error("Invalid group limit");
        }
        result[field] = value;
    }
    return result;
}

export async function checkGroupMemberships(groupId, actor, ids, repository = groupGrpcRepository) {
    validateUUID(groupId, "group ID");
    validateUUID(actor, "user ID");
    if (!Array.isArray(ids) || !ids.length || ids.length > 100) {
        throw createGrpcError("Expected 1-100 members", grpc.status.INVALID_ARGUMENT);
    }
    if (!await repository.findGroupMembership(groupId, actor)) {
        throw createGrpcError("Membership required", grpc.status.PERMISSION_DENIED);
    }
    for (const id of ids) validateUUID(id, "member ID");
    const unique = [...new Set(ids.map(id => id.toLowerCase()))];
    const rows = await repository.findGroupMembershipsByIds(groupId, unique);
    const members = new Map(rows.map(row => [row.user_id, row.role]));
    return { results: unique.map(user_id => ({
        user_id, is_member: members.has(user_id), role: members.get(user_id) ?? ""
    })) };
}
