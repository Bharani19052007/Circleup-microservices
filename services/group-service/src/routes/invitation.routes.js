import express from "express";

import { authenticate }
    from "../middleware/auth.middleware.js";

import {
    getMyInvitations,
    acceptInvitation,
    declineInvitation,
    revokeInvitation,
    joinGroupByLink
} from "../controllers/invitation.controller.js";

const router = express.Router();

// 1. Get received invitations
router.get(
    "/",
    authenticate,
    getMyInvitations
);

// 2. Join group using invitation link
router.post(
    "/join",
    authenticate,
    joinGroupByLink
);

// 3. Accept invitation
router.post(
    "/:invitationId/accept",
    authenticate,
    acceptInvitation
);

// 4. Decline invitation
router.post(
    "/:invitationId/decline",
    authenticate,
    declineInvitation
);

// 5. Revoke invitation
router.patch(
    "/:invitationId/revoke",
    authenticate,
    revokeInvitation
);

export default router;