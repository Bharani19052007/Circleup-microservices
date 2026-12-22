
import groupClient, {
    createServiceMetadata
} from "../grpc/groupClient.js";

function callGroupService(method, request) {
    return new Promise((resolve, reject) => {
        const metadata = createServiceMetadata();

        groupClient[method](
            request,
            metadata,
            (error, response) => {
                if (error) {
                    return reject(error);
                }

                resolve(response);
            }
        );
    });
}

export async function checkGroupExists(groupId) {
    const response = await callGroupService(
        "CheckGroupExists",
        { group_id: groupId }
    );

    if (!response.exists) {
        throw new Error("Group does not exist");
    }

    return true;
}

export async function checkMembership(groupId, userId) {
    const response = await callGroupService(
        "CheckMembership",
        {
            group_id: groupId,
            user_id: userId
        }
    );

    if (!response.is_member) {
        throw new Error("User is not a group member");
    }

    return true;
}

export async function checkGroupPermission(
    groupId,
    userId,
    permission
) {
    const response = await callGroupService(
        "CheckGroupPermission",
        {
            group_id: groupId,
            user_id: userId,
            permission
        }
    );

    if (!response.allowed) {
        throw new Error("Permission denied");
    }

    return true;
}

export async function getStorageLimit(groupId) {
    const response = await callGroupService(
        "GetStorageLimit",
        { group_id: groupId }
    );

    const limit = Number(response.storage_limit_bytes);

    if (!Number.isSafeInteger(limit) || limit <= 0) {
        throw new Error("Invalid group storage limit");
    }

    return limit;
}

export async function checkFeatureEnabled(groupId, feature) {
    const response = await callGroupService(
        "CheckFeatureEnabled",
        {
            group_id: groupId,
            feature
        }
    );

    if (!response.enabled) {
        throw new Error("Feature is disabled for this group");
    }

    return true;
}

export async function getGroupRules(groupId) {
    return callGroupService(
        "GetGroupRules",
        { group_id: groupId }
    );
}
