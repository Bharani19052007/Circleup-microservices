
import * as invitationService
    from "../services/invitation.service.js";

export async function createInvitation(req, res) {

    try {

        // 1. Extract group ID from URL
        const { groupId } = req.params;

        // 2. Extract authenticated user ID
        const userId = req.user?.id;

        // 3. Extract invitation details
        const { invite_type, recipient } =
            req.body ?? {};

        // 4. Call invitation service
        const invitation =
            await invitationService.createInvitation(
                groupId,
                userId,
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

        console.error(
            "Create invitation error:",
            error.message
        );

        // 6. Determine HTTP status code
        const statusCode =
            [400, 401, 403, 404].includes(error.statusCode)
                ? error.statusCode
                : 500;

        // 7. Return error response
        return res.status(statusCode).json({
            success: false,
            message: statusCode === 500
                ? "Internal server error"
                : error.message
        });
    }
}
