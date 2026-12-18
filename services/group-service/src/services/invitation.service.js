
import crypto from "node:crypto";

import * as invitationRepository
    from "../repositories/invitation.repository.js";

// Helper function for custom errors
function createError(message, statusCode) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

// Create group invitation
export async function createInvitation(
    groupId,
    userId,
    inviteType,
    recipient
) {

    // 1. Check authentication
    if (!userId) {
        throw createError(
            "Authentication required", 401
        );
    }

    // 2. Validate group ID
    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!groupId || !uuidRegex.test(groupId)) {
        throw createError(
            "Invalid group ID", 400
        );
    }

    // 3. Validate invitation type
    const allowedTypes = ["EMAIL", "PHONE", "LINK"];

    if (!allowedTypes.includes(inviteType)) {
        throw createError(
            "Invalid invitation type", 400
        );
    }

    // 4. Check group ownership
    const group =
        await invitationRepository.findOwnedGroup(
            groupId,
            userId
        );

    if (!group) {
        throw createError(
            "Group not found or access denied", 404
        );
    }

    // 5. Initialize invitation variables
    let normalizedRecipient = null;
    let token = null;
    let tokenHash = null;

    // 6. Validate email
    if (inviteType === "EMAIL") {

        if (typeof recipient !== "string") {
            throw createError(
                "Email address is required", 400
            );
        }

        normalizedRecipient =
            recipient.trim().toLowerCase();

        const emailRegex =
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!emailRegex.test(normalizedRecipient)) {
            throw createError(
                "Invalid email address", 400
            );
        }
    }

    // 7. Validate phone number
    if (inviteType === "PHONE") {

        if (typeof recipient !== "string") {
            throw createError(
                "Phone number is required", 400
            );
        }

        normalizedRecipient = recipient.trim();

        const phoneRegex = /^\+[1-9]\d{7,14}$/;

        if (!phoneRegex.test(normalizedRecipient)) {
            throw createError(
                "Phone must include country code", 400
            );
        }
    }

    // 8. Generate secure link token
    if (inviteType === "LINK") {

        if (recipient !== undefined && recipient !== null) {
            throw createError(
                "Link invitation does not require a recipient",
                400
            );
        }

        token = crypto
            .randomBytes(32)
            .toString("hex");

        tokenHash = crypto
            .createHash("sha256")
            .update(token)
            .digest("hex");
    }

    // 9. Prepare database object
    const invitationData = {
        group_id: groupId,
        invited_by: userId,
        invite_type: inviteType,
        recipient: normalizedRecipient,
        token_hash: tokenHash,
        status: "PENDING"
    };

    // 10. Store invitation
    const invitation =
        await invitationRepository.createInvitation(
            invitationData
        );

    // 11. Return link for LINK invitations
    if (inviteType === "LINK") {

        const frontendUrl =
            process.env.FRONTEND_ORIGIN ||
            "http://localhost:5173";

        return {
            ...invitation,
            invitation_link:
                `${frontendUrl}/join?token=${token}`
        };
    }

    return invitation;
}
