
import crypto from "node:crypto";

import * as invitationRepository
    from "../repositories/invitation.repository.js";

// Helper function for custom errors
function createError(message, statusCode) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

export function isDuplicatePendingInvitationError(error) {
    if (error?.code !== "23505") {
        return false;
    }

    const constraintPattern = /(^|[^a-z0-9_])uq_pending_group_recipient([^a-z0-9_]|$)/i;
    return [error.constraint, error.message, error.details].some(
        (value) => typeof value === "string" && constraintPattern.test(value)
    );
}

// Create group invitation
export async function createInvitation(
    groupId,
    user,
    inviteType,
    recipient
) {

    // 1. Check authentication
const userId = user?.id;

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

    // 4. Initialize and validate invitation input before database queries
    let normalizedRecipient = null;
    let token = null;
    let tokenHash = null;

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

        if (normalizedRecipient.length > 254 || !emailRegex.test(normalizedRecipient)) {
            throw createError(
                "Invalid email address", 400
            );
        }
    }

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

    // 5. Check group ownership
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

    // 8. Generate secure link token
// Prevent self-invitation
if (
    (inviteType === "EMAIL" &&
        normalizedRecipient === user.verifiedEmail) ||

    (inviteType === "PHONE" &&
        normalizedRecipient === user.verifiedPhone)
) {
    throw createError(
        "You cannot invite yourself",
        400
    );
}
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
    // 10. Store invitation and prevent duplicates
let invitation;

try {

    invitation =
        await invitationRepository.createInvitation(
            invitationData
        );

} catch (error) {

    // Check duplicate pending invitation
    if (isDuplicatePendingInvitationError(error)) {
        throw createError(
            "A pending invitation already exists for this recipient",
            409
        );
    }

    // Forward unexpected database errors
    throw error;
}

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

export async function getMyInvitations(user) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Extract verified contact information
    const verifiedEmail =
        user.verifiedEmail || null;

    const verifiedPhone =
        user.verifiedPhone || null;

    // 3. Check whether verified contacts exist
    if (!verifiedEmail && !verifiedPhone) {
        return [];
    }

    // 4. Retrieve matching invitations
    const invitations =
        await invitationRepository.getMyInvitations(
            verifiedEmail,
            verifiedPhone
        );

    // 5. Return invitations to controller
    return invitations;
}

export async function acceptInvitation(invitationId, user) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Validate invitation UUID
    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        typeof invitationId !== "string" ||
        !uuidRegex.test(invitationId)
    ) {
        throw createError(
            "Invalid invitation ID",
            400
        );
    }

    // 3. Extract authenticated identity
    const userId = user.id;
    const verifiedEmail = user.verifiedEmail ?? null;
    const verifiedPhone = user.verifiedPhone ?? null;

    // 4. Require at least one verified contact
    if (!verifiedEmail && !verifiedPhone) {
        throw createError(
            "A verified email or phone number is required",
            403
        );
    }

    try {

        // 5. Call repository
        const result =
            await invitationRepository.acceptInvitation(
                invitationId,
                userId,
                verifiedEmail,
                verifiedPhone
            );

        // 6. Return successful result
        return result;

    } catch (error) {

        // 7. Map known PostgreSQL exceptions
        if (error.code === "CU403" && error.message === "ACCOUNT_DELETED") {
            throw createError(
                "Account is deleted",
                403
            );
        }

        if (error.code === "P0001") {

            switch (error.message) {

                case "AUTHENTICATION_REQUIRED":
                    throw createError(
                        "Authentication required",
                        401
                    );

                case "INVITATION_NOT_FOUND":
                    throw createError(
                        "Invitation not found or access denied",
                        404
                    );

                case "INVITATION_ALREADY_PROCESSED":
                    throw createError(
                        "Invitation has already been processed",
                        409
                    );

                case "ALREADY_GROUP_MEMBER":
                    throw createError(
                        "You are already a member of this group",
                        409
                    );

                case "INVITATION_EXPIRED":
                    throw createError(
                        "Invitation has expired",
                        410
                    );
            }
        }

        // 8. Forward unexpected errors
        throw error;
    }
}
export async function declineInvitation(invitationId, user) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Validate invitation UUID
    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        typeof invitationId !== "string" ||
        !uuidRegex.test(invitationId)
    ) {
        throw createError(
            "Invalid invitation ID",
            400
        );
    }

    // 3. Extract authenticated identity
    const userId = user.id;
    const verifiedEmail = user.verifiedEmail ?? null;
    const verifiedPhone = user.verifiedPhone ?? null;

    // 4. Require verified contact information
    if (!verifiedEmail && !verifiedPhone) {
        throw createError(
            "A verified email or phone number is required",
            403
        );
    }

    try {

        // 5. Call repository
        const result =
            await invitationRepository.declineInvitation(
                invitationId,
                userId,
                verifiedEmail,
                verifiedPhone
            );

        // 6. Return successful result
        return result;

    } catch (error) {

        // 7. Map PostgreSQL exceptions
        if (error.code === "P0001") {

            switch (error.message) {

                case "AUTHENTICATION_REQUIRED":
                    throw createError(
                        "Authentication required",
                        401
                    );

                case "INVITATION_NOT_FOUND":
                    throw createError(
                        "Invitation not found or access denied",
                        404
                    );

                case "INVITATION_ALREADY_PROCESSED":
                    throw createError(
                        "Invitation has already been processed",
                        409
                    );

                case "INVITATION_EXPIRED":
                    throw createError(
                        "Invitation has expired",
                        410
                    );
            }
        }

        // 8. Forward unexpected errors
        throw error;
    }
}

export async function revokeInvitation(
    invitationId,
    user
) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Validate invitation UUID
    const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        typeof invitationId !== "string" ||
        !uuidRegex.test(invitationId)
    ) {
        throw createError(
            "Invalid invitation ID",
            400
        );
    }

    // 3. Extract authenticated user ID
    const userId = user.id;

    try {

        // 4. Call repository
        const result =
            await invitationRepository.revokeInvitation(
                invitationId,
                userId
            );

        // 5. Return successful result
        return result;

    } catch (error) {

        // 6. Map PostgreSQL exceptions
        if (error.code === "P0001") {

            switch (error.message) {

                case "AUTHENTICATION_REQUIRED":
                    throw createError(
                        "Authentication required",
                        401
                    );

                case "INVITATION_NOT_FOUND":
                    throw createError(
                        "Invitation not found or access denied",
                        404
                    );

                case "INVITATION_ALREADY_PROCESSED":
                    throw createError(
                        "Invitation has already been processed",
                        409
                    );

                case "INVITATION_EXPIRED":
                    throw createError(
                        "Invitation has expired",
                        410
                    );
            }
        }

        // 7. Forward unexpected errors
        throw error;
    }
}
export async function getGroupInvitations(groupId, user) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Validate group UUID
    const uuidRegex =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (
        typeof groupId !== "string" ||
        !uuidRegex.test(groupId)
    ) {
        throw createError(
            "Invalid group ID",
            400
        );
    }

    // 3. Extract authenticated user ID
    const userId = user.id;

    // 4. Call repository
    const invitations =
        await invitationRepository.getGroupInvitations(
            groupId,
            userId
        );

    // 5. Check group existence and ownership
    if (invitations === null) {
        throw createError(
            "Group not found or access denied",
            404
        );
    }

    // 6. Get current timestamp
    const currentTime = Date.now();

    // 7. Calculate effective invitation status
    const updatedInvitations = invitations.map(
        (invitation) => {

            if (
                invitation.status === "PENDING" &&
                new Date(invitation.expires_at).getTime()
                    <= currentTime
            ) {
                return {
                    ...invitation,
                    status: "EXPIRED"
                };
            }

            return invitation;
        }
    );

    // 8. Return invitation records
    return updatedInvitations;
}
export async function joinGroupByLink(token, user) {

    // 1. Validate authenticated user
    if (!user?.id) {
        throw createError(
            "Authentication required",
            401
        );
    }

    // 2. Check whether invitation token is provided
    if (typeof token !== "string" || !token.trim()) {
        throw createError(
            "Invitation token is required",
            400
        );
    }

    // 3. Remove unnecessary spaces
    const normalizedToken = token.trim();

    // 4. Validate invitation token format
    const tokenRegex = /^[0-9a-f]{64}$/;

    if (!tokenRegex.test(normalizedToken)) {
        throw createError(
            "Invalid invitation token format",
            400
        );
    }

    // 5. Generate SHA-256 hash
    const tokenHash = crypto
        .createHash("sha256")
        .update(normalizedToken)
        .digest("hex");

    // 6. Extract authenticated user ID
    const userId = user.id;

    try {

        // 7. Call repository layer
        const result =
            await invitationRepository.joinGroupByLink(
                tokenHash,
                userId
            );

        // 8. Return successful result
        return result;

    } catch (error) {

        // 9. Handle PostgreSQL exceptions
        if (error.code === "CU403" && error.message === "ACCOUNT_DELETED") {
            throw createError(
                "Account is deleted",
                403
            );
        }

        if (error.code === "P0001") {

            switch (error.message) {

                case "AUTHENTICATION_REQUIRED":
                    throw createError(
                        "Authentication required",
                        401
                    );

                case "INVITATION_NOT_FOUND":
                    throw createError(
                        "Invalid invitation link",
                        404
                    );

                case "INVITATION_EXPIRED":
                    throw createError(
                        "Invitation link has expired",
                        410
                    );

                case "INVITATION_ALREADY_PROCESSED":
                    throw createError(
                        "Invitation link has already been used or revoked",
                        409
                    );

                case "ALREADY_GROUP_MEMBER":
                    throw createError(
                        "You are already a member of this group",
                        409
                    );
            }
        }

        // 10. Forward unexpected errors
        throw error;
    }
}