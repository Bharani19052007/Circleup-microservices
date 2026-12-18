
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

        console.error("Create group error:", error.message);

        const statusCode = [400, 401, 403, 409].includes(
            error.statusCode
        ) ? error.statusCode : 500;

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

        console.error(
            "Get groups error:",
            error.message
        );

        const statusCode =
            error.statusCode === 401 ? 401 : 500;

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

        console.error(
            "Get group details error:",
            error.message
        );

        const statusCode =
            [400, 401, 404].includes(error.statusCode)
                ? error.statusCode
                : 500;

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

        console.error(
            "Update group error:",
            error.message
        );

        const statusCode =
            [400, 401, 404].includes(error.statusCode)
                ? error.statusCode
                : 500;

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

        console.error(
            "Delete group error:",
            error.message
        );

        const statusCode =
            [400, 401, 404].includes(error.statusCode)
                ? error.statusCode
                : 500;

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

        console.error(
            "Get group members error:",
            error.message
        );

        const statusCode =
            [400, 401, 404].includes(error.statusCode)
                ? error.statusCode
                : 500;

        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}
