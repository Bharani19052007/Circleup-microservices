import * as groupClient from "../grpc/groupClient.js";

export async function checkGroupExists(groupId, options = {}) {
    const response = await groupClient.checkGroupExists(groupId, options);

    if (!response?.exists) {
        throw new Error("Group does not exist");
    }

    return true;
}

export async function checkMembership(groupId, userId, accessToken, options = {}) {
    const response = await groupClient.checkMembership(groupId, userId, accessToken, options);

    if (!response?.is_member) {
        throw new Error("User is not a group member");
    }

    return response;
}

export async function checkGroupPermission(groupId, userId, permission, accessToken, options = {}) {
    const response = await groupClient.checkGroupPermission(
        groupId,
        userId,
        permission,
        accessToken,
        options
    );

    if (!response?.allowed) {
        throw new Error("Permission denied");
    }

    return true;
}

export async function getStorageLimit(groupId, userId, accessToken, options = {}) {
    const response = await groupClient.getStorageLimit(
        groupId,
        userId,
        accessToken,
        options
    );

    if (response?.limit_bytes == null) {
        return null;
    }

    const limit = Number(response.limit_bytes);
    if (!Number.isSafeInteger(limit) || limit < 0) {
        throw new Error("Invalid group storage limit");
    }

    return {
        groupId: response.group_id,
        limitBytes: limit,
        usedBytes: response.used_bytes != null ? Number(response.used_bytes) : null,
        availableBytes: response.available_bytes != null ? Number(response.available_bytes) : null,
        overLimit: Boolean(response.over_limit),
        usageAvailable: Boolean(response.usage_available)
    };
}

export async function checkFeatureEnabled(groupId, userId, feature, accessToken, options = {}) {
    const response = await groupClient.checkFeatureEnabled(
        groupId,
        userId,
        feature,
        accessToken,
        options
    );

    if (!response?.enabled) {
        throw new Error("Feature is disabled for this group");
    }

    return true;
}

export async function getGroupRules(groupId, userId, accessToken, options = {}) {
    return groupClient.getGroupRules(groupId, userId, accessToken, options);
}
