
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
