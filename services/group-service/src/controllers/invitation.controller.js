
import * as invitationService
    from "../services/invitation.service.js";

export async function createInvitation(req, res) {

    try {

        // 1. Extract group ID from URL
        const { groupId } = req.params;

        // 2. Extract authenticated user ID
        const user = req.user;

        // 3. Extract invitation details
        const { invite_type, recipient } =
            req.body ?? {};

        // 4. Call invitation service
        const invitation =
    await invitationService.createInvitation(
        groupId,
        user,
        invite_type,
        recipient
    );

        // 5. Return success response
        return res.status(201).json({
            success: true,
            message: "Invitation created successfully",
            data: invitation
        });

    } catch (error) {

        // 6. Determine HTTP status code
        const statusCode =
    [400, 401, 403, 404, 409].includes(error?.statusCode)
        ? error.statusCode
        : 500;

        if (statusCode === 500) {
            console.error("Create invitation failed", {
                name: error?.name,
                code: error?.code
            });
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

export async function getMyInvitations(req, res) {

    try {

        // 1. Extract authenticated user
        const user = req.user;

        // 2. Call invitation service
        const invitations =
            await invitationService.getMyInvitations(user);

        // 3. Return successful response
        return res.status(200).json({
            success: true,
            message: "Invitations retrieved successfully",
            count: invitations.length,
            data: invitations
        });

    } catch (error) {

        // 5. Determine HTTP status code
        const statusCode =
            error?.statusCode === 401 ? 401 : 500;

        if (statusCode === 500) {
            console.error("Get my invitations failed", {
                name: error?.name,
                code: error?.code
            });
        }

        // 6. Return error response
        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}

export async function acceptInvitation(req, res) {

    try {

        // 1. Extract invitation ID from URL
        const { invitationId } = req.params;

        // 2. Extract authenticated user
        const user = req.user;

        // 3. Call invitation service
        const result =
            await invitationService.acceptInvitation(
                invitationId,
                user
            );

        // 4. Return successful response
        return res.status(200).json({
            success: true,
            message: "Invitation accepted successfully",
            data: result
        });

    } catch (error) {

        // 6. Determine HTTP status code
        const allowedStatusCodes = [
            400, 401, 403, 404, 409, 410
        ];

        const statusCode =
            allowedStatusCodes.includes(error?.statusCode)
                ? error.statusCode
                : 500;

        if (statusCode === 500) {
            console.error("Accept invitation failed", {
                name: error?.name,
                code: error?.code
            });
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
export async function declineInvitation(req, res) {

    try {

        // 1. Extract invitation ID from URL
        const { invitationId } = req.params;

        // 2. Extract authenticated user
        const user = req.user;

        // 3. Call invitation service
        const result =
            await invitationService.declineInvitation(
                invitationId,
                user
            );

        // 4. Return successful response
        return res.status(200).json({
            success: true,
            message: "Invitation declined successfully",
            data: result
        });

    } catch (error) {

        // 6. Determine HTTP status code
        const allowedStatusCodes = [
            400, 401, 403, 404, 409, 410
        ];

        const statusCode =
            allowedStatusCodes.includes(error?.statusCode)
                ? error.statusCode
                : 500;

        if (statusCode === 500) {
            console.error("Decline invitation failed", {
                name: error?.name,
                code: error?.code
            });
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

export async function revokeInvitation(req, res) {

    try {

        // 1. Extract invitation ID from URL
        const { invitationId } = req.params;

        // 2. Get authenticated user
        const user = req.user;

        // 3. Call the service layer
        const result = await invitationService.revokeInvitation(
            invitationId,
            user
        );

        // 4. Return successful response
        return res.status(200).json({
            success: true,
            message: "Invitation revoked successfully",
            data: result
        });

    } catch (error) {

        // 5. Handle expected errors
        const statusCode = [400, 401, 404, 409, 410]
            .includes(error.statusCode)
            ? error.statusCode
            : 500;

        // 6. Log unexpected errors
        if (statusCode === 500) {
            console.error(
                "Revoke invitation failed",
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
export async function getGroupInvitations(req, res) {

    try {

        // 1. Extract group ID from URL
        const { groupId } = req.params;

        // 2. Get authenticated user
        const user = req.user;

        // 3. Call service layer
        const invitations =
            await invitationService.getGroupInvitations(
                groupId,
                user
            );

        // 4. Return successful response
        return res.status(200).json({
            success: true,
            message: "Group invitations retrieved successfully",
            count: invitations.length,
            data: invitations
        });

    } catch (error) {

        // 5. Handle expected errors
        const statusCode = [400, 401, 404]
            .includes(error.statusCode)
            ? error.statusCode
            : 500;

        // 6. Log unexpected errors
        if (statusCode === 500) {
            console.error(
                "Get group invitations failed",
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
export async function joinGroupByLink(req, res) {

    try {

        // 1. Extract invitation token from request body
        const token = req.body?.token;

        // 2. Get authenticated user
        const user = req.user;

        // 3. Call service layer
        const result =
            await invitationService.joinGroupByLink(
                token,
                user
            );

        // 4. Return successful response
        return res.status(200).json({
            success: true,
            message: "Joined group successfully",
            data: result
        });

    } catch (error) {

        // 5. Handle expected HTTP errors
        const statusCode = [400, 401, 404, 409, 410]
            .includes(error.statusCode)
            ? error.statusCode
            : 500;

        // 6. Log unexpected errors
        if (statusCode === 500) {
            console.error(
                "Join group by link failed",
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