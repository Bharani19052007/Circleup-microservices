
import * as groupService from "../services/group.service.js";

export async function createGroup(req, res) {

    try {

        const { name, description } = req.body ?? {};

        const ownerId = req.user?.id;

        const group = await groupService.createGroup(
            name,
            description,
            ownerId
        );

        return res.status(201).json({
            success: true,
            message: "Group created successfully",
            data: group
        });

    } catch (error) {

        const statusCode = [400, 401, 403, 409].includes(
            error?.statusCode
        ) ? error.statusCode : 500;

        if (statusCode === 500) {
            console.error("Create group failed", {
                name: error?.name,
                code: error?.code
            });
        }

        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });

    }
}

export async function getMyGroups(req, res) {

    try {

        const userId = req.user?.id;

        const groups =
            await groupService.getMyGroups(userId);

        return res.status(200).json({
            success: true,
            message: "Groups retrieved successfully",
            count: groups.length,
            data: groups
        });

    } catch (error) {

        const statusCode =
            error?.statusCode === 401 ? 401 : 500;

        if (statusCode === 500) {
            console.error("Get groups failed", {
                name: error?.name,
                code: error?.code
            });
        }

        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });

    }
}

export async function getGroupById(req, res) {

    try {

        const { groupId } = req.params;

        const userId = req.user?.id;

        const group =
            await groupService.getGroupById(
                groupId,
                userId
            );

        return res.status(200).json({
            success: true,
            message: "Group retrieved successfully",
            data: group
        });

    } catch (error) {

        const statusCode =
            [400, 401, 404].includes(error?.statusCode)
                ? error.statusCode
                : 500;

        if (statusCode === 500) {
            console.error("Get group details failed", {
                name: error?.name,
                code: error?.code
            });
        }

        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });

    }
}

export async function updateGroup(req, res) {

    try {

        const { groupId } = req.params;

        const userId = req.user?.id;

        const group = await groupService.updateGroup(
            groupId,
            userId,
            req.body
        );

        return res.status(200).json({
            success: true,
            message: "Group updated successfully",
            data: group
        });

    } catch (error) {

        const statusCode =
            [400, 401, 404].includes(error?.statusCode)
                ? error.statusCode
                : 500;

        if (statusCode === 500) {
            console.error("Update group failed", {
                name: error?.name,
                code: error?.code
            });
        }

        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}

export async function deleteGroup(req, res) {

    try {

        const { groupId } = req.params;

        const userId = req.user?.id;

        const group = await groupService.deleteGroup(
            groupId,
            userId
        );

        return res.status(200).json({
            success: true,
            message: "Group deleted successfully",
            data: group
        });

    } catch (error) {

        const statusCode =
            [400, 401, 404].includes(error?.statusCode)
                ? error.statusCode
                : 500;

        if (statusCode === 500) {
            console.error("Delete group failed", {
                name: error?.name,
                code: error?.code
            });
        }

        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}

export async function getGroupMembers(req, res) {

    try {

        const { groupId } = req.params;

        const userId = req.user?.id;

        const members =
            await groupService.getGroupMembers(
                groupId,
                userId
            );

        return res.status(200).json({
            success: true,
            message: "Group members retrieved successfully",
            count: members.length,
            data: members
        });

    } catch (error) {

        const statusCode =
            [400, 401, 404].includes(error?.statusCode)
                ? error.statusCode
                : 500;

        if (statusCode === 500) {
            console.error("Get group members failed", {
                name: error?.name,
                code: error?.code
            });
        }

        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}
// Remove a member from a group
export async function removeGroupMember(req, res) {

    try {

        // 1. Extract group ID and target user ID
        const { groupId, userId } = req.params;

        // 2. Get authenticated user
        const user = req.user;

        // 3. Call service layer
        const result =
            await groupService.removeGroupMember(
                groupId,
                userId,
                user
            );

        // 4. Return successful response
        return res.status(200).json({
            success: true,
            message: "Group member removed successfully",
            data: result
        });

    } catch (error) {

        // 5. Handle expected HTTP errors
        const statusCode = [400, 401, 403, 404, 409]
            .includes(error.statusCode)
            ? error.statusCode
            : 500;

        // 6. Log unexpected errors
        if (statusCode === 500) {
            console.error(
                "Remove group member failed",
                error.code
            );
        }

        // 7. Return error response
        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}
// Allow an authenticated member to leave a group
export async function leaveGroup(req, res) {

    try {

        // 1. Extract group ID from URL
        const { groupId } = req.params;

        // 2. Get authenticated user
        const user = req.user;

        // 3. Call service layer
        const result = await groupService.leaveGroup(
            groupId,
            user
        );

        // 4. Return successful response
        return res.status(200).json({
            success: true,
            message: "Left group successfully",
            data: result
        });

    } catch (error) {

        // 5. Handle expected HTTP errors
        const statusCode = [400, 401, 404, 409]
            .includes(error.statusCode)
            ? error.statusCode
            : 500;

        // 6. Log unexpected errors
        if (statusCode === 500) {
            console.error(
                "Leave group failed",
                error.code
            );
        }

        // 7. Return error response
        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}