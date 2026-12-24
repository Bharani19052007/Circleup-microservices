import * as groupRepository from "../repositories/group.repository.js";

const MAX_GROUP_NAME_LENGTH = 100;
const MAX_GROUP_DESCRIPTION_LENGTH = 500;
const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createError(message, statusCode) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

export async function createGroup(name, description, ownerId) {

    if (!ownerId) {
        throw createError("Authentication required", 401);
    }

    if (typeof name !== "string" || name.trim().length === 0) {
        throw createError("Group name is required", 400);
    }

    const groupName = name.trim();

    if (groupName.length > MAX_GROUP_NAME_LENGTH) {
        throw createError(
            `Group name cannot exceed ${MAX_GROUP_NAME_LENGTH} characters`,
            400
        );
    }

    if (
        description !== undefined &&
        description !== null &&
        typeof description !== "string"
    ) {
        throw createError("Description must be a string", 400);
    }

    const groupDescription = description?.trim() || null;

    if (groupDescription && groupDescription.length > MAX_GROUP_DESCRIPTION_LENGTH) {
        throw createError(
            `Group description cannot exceed ${MAX_GROUP_DESCRIPTION_LENGTH} characters`,
            400
        );
    }

    const group = await groupRepository.createGroup(
        groupName,
        groupDescription,
        ownerId
    );

    return group;
}   



export async function getMyGroups(userId) {

    if (!userId) {
        throw createError(
            "Authentication required",
            401
        );
    }

    const groups =
        await groupRepository.getMyGroups(userId);

    return groups;
}

export async function getGroupById(groupId, userId) {

    if (!userId) {
        throw createError(
            "Authentication required",
            401
        );
    }

    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!groupId || !uuidRegex.test(groupId)) {
        throw createError(
            "Invalid group ID",
            400
        );
    }

    const group =
        await groupRepository.getGroupById(
            groupId,
            userId
        );

    if (!group) {
        throw createError(
            "Group not found",
            404
        );
    }

    return group;
}

export async function updateGroup(groupId, userId, body) {

    if (!userId) {
        throw createError(
            "Authentication required", 401
        );
    }

    if (typeof groupId !== "string" || !UUID_REGEX.test(groupId)) {
        throw createError(
            "Invalid group ID", 400
        );
    }

    if (!body || typeof body !== "object"
        || Array.isArray(body)) {
        throw createError(
            "Invalid request body", 400
        );
    }

    const allowedFields = ["name", "description"];

    const invalidFields = Object.keys(body)
        .filter(key => !allowedFields.includes(key));

    if (invalidFields.length > 0) {
        throw createError(
            "Only name and description can be updated",
            400
        );
    }

    const updates = {};

    // Validate group name
    if (body.name !== undefined) {

        if (typeof body.name !== "string"
            || body.name.trim().length === 0) {

            throw createError(
                "Group name is required", 400
            );
        }

        if (body.name.trim().length > MAX_GROUP_NAME_LENGTH) {
            throw createError(
                `Group name cannot exceed ${MAX_GROUP_NAME_LENGTH} characters`,
                400
            );
        }

        updates.name = body.name.trim();
    }

    // Validate description
    if (body.description !== undefined) {

        if (body.description !== null
            && typeof body.description !== "string") {

            throw createError(
                "Description must be a string or null",
                400
            );
        }

        const trimmedDescription = body.description?.trim() || null;

        if (trimmedDescription && trimmedDescription.length > MAX_GROUP_DESCRIPTION_LENGTH) {
            throw createError(
                `Group description cannot exceed ${MAX_GROUP_DESCRIPTION_LENGTH} characters`,
                400
            );
        }

        updates.description = trimmedDescription;
    }

    // Check whether any fields were provided
    if (Object.keys(updates).length === 0) {
        throw createError(
            "No fields provided for update", 400
        );
    }

    const group = await groupRepository.updateGroup(
        groupId,
        userId,
        updates
    );

    if (!group) {
        throw createError(
            "Group not found or update not permitted",
            404
        );
    }

    return group;
}

export async function deleteGroup(groupId, userId) {

    if (!userId) {
        throw createError(
            "Authentication required", 401
        );
    }

    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!groupId || !uuidRegex.test(groupId)) {
        throw createError(
            "Invalid group ID", 400
        );
    }

    const group = await groupRepository.deleteGroup(
        groupId,
        userId
    );

    if (!group) {
        throw createError(
            "Group not found or deletion not permitted",
            404
        );
    }

    return group;
}

export async function getGroupMembers(groupId, userId) {

    if (!userId) {
        throw createError(
            "Authentication required", 401
        );
    }

    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!groupId || !uuidRegex.test(groupId)) {
        throw createError(
            "Invalid group ID", 400
        );
    }

    const membership =
        await groupRepository.findGroupMembership(
            groupId,
            userId
        );

    if (!membership) {
        throw createError(
            "Group not found or access denied", 404
        );
    }

    const members =
        await groupRepository.getGroupMembers(groupId);

    return members;
}
// Remove a member from a group
export async function removeGroupMember(
    groupId,
    targetUserId,
    user
) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Define UUID validation pattern
    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    // 3. Validate group ID
    if (
        typeof groupId !== "string" ||
        !uuidRegex.test(groupId)
    ) {
        throw createError(
            "Invalid group ID",
            400
        );
    }

    // 4. Validate target user ID
    if (
        typeof targetUserId !== "string" ||
        !uuidRegex.test(targetUserId)
    ) {
        throw createError(
            "Invalid user ID",
            400
        );
    }

    // 5. Extract authenticated user ID
    const actorId = user.id;

    try {

        // 6. Call repository layer
        const result =
            await groupRepository.removeGroupMember(
                groupId,
                actorId,
                targetUserId
            );

        // 7. Return removed member details
        return result;

    } catch (error) {

        // 8. Handle PostgreSQL exceptions
        if (error.code === "P0001") {

            switch (error.message) {

                case "AUTHENTICATION_REQUIRED":
                    throw createError(
                        "Authentication required",
                        401
                    );

                case "INVALID_REQUEST":
                    throw createError(
                        "Invalid request",
                        400
                    );

                case "GROUP_NOT_FOUND":
                    throw createError(
                        "Group not found",
                        404
                    );

                case "GROUP_OWNER_REQUIRED":
                    throw createError(
                        "Only the group owner can remove members",
                        403
                    );

                case "OWNER_CANNOT_REMOVE_SELF":
                    throw createError(
                        "Group owner cannot remove themselves",
                        409
                    );

                case "GROUP_MEMBER_NOT_FOUND":
                    throw createError(
                        "Group member not found",
                        404
                    );
            }
        }

        // 9. Forward unexpected errors
        throw error;
    }
}
// Allow an authenticated member to leave a group
export async function leaveGroup(groupId, user) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Define UUID validation pattern
    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    // 3. Validate group ID
    if (
        typeof groupId !== "string" ||
        !uuidRegex.test(groupId)
    ) {
        throw createError(
            "Invalid group ID",
            400
        );
    }

    // 4. Extract authenticated user ID
    const userId = user.id;

    try {

        // 5. Call repository layer
        const result =
            await groupRepository.leaveGroup(
                groupId,
                userId
            );

        // 6. Return successful result
        return result;

    } catch (error) {

        // 7. Handle PostgreSQL exceptions
        if (error.code === "P0001") {

            switch (error.message) {

                case "AUTHENTICATION_REQUIRED":
                    throw createError(
                        "Authentication required",
                        401
                    );

                case "INVALID_GROUP_ID":
                    throw createError(
                        "Invalid group ID",
                        400
                    );

                case "GROUP_NOT_FOUND":
                    throw createError(
                        "Group not found",
                        404
                    );

                case "OWNER_CANNOT_LEAVE":
                    throw createError(
                        "Transfer group ownership before leaving",
                        409
                    );

                case "GROUP_MEMBER_NOT_FOUND":
                    throw createError(
                        "You are not a member of this group",
                        404
                    );
            }
        }

        // 8. Forward unexpected errors
        throw error;
    }
}