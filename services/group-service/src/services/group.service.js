import * as groupRepository from "../repositories/group.repository.js";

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

    if (groupName.length > 100) {
        throw createError(
            "Group name cannot exceed 100 characters",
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

    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!groupId || !uuidRegex.test(groupId)) {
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

        if (body.name.trim().length > 100) {
            throw createError(
                "Group name cannot exceed 100 characters",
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

        updates.description =
            body.description?.trim() || null;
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
