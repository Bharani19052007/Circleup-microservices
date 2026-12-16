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