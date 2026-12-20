import express from "express";

import { authenticate }
    from "../middleware/auth.middleware.js";


import {
    createGroup,
    getMyGroups,
    getGroupById,
    updateGroup,
    deleteGroup,
    getGroupMembers,
    removeGroupMember,
    leaveGroup
} from "../controllers/group.controller.js";

import {
    createInvitation,
    getGroupInvitations
} from "../controllers/invitation.controller.js";


import groupSettingsRoutes
    from "./groupSettings.routes.js";

const router = express.Router();

router.use(groupSettingsRoutes);

// 1. Create group
router.post("/", authenticate, createGroup);

// 2. Get my groups
router.get("/", authenticate, getMyGroups);

// 3. Get group members
router.get(
    "/:groupId/members",
    authenticate,
    getGroupMembers
);

// 4. Remove group member (Owner only)
router.delete(
    "/:groupId/members/:userId",
    authenticate,
    removeGroupMember
);

// 5. Leave group
router.delete(
    "/:groupId/leave",
    authenticate,
    leaveGroup
);

// 6. Create group invitation
router.post(
    "/:groupId/invitations",
    authenticate,
    createInvitation
);

// 7. Get group invitations (Owner only)
router.get(
    "/:groupId/invitations",
    authenticate,
    getGroupInvitations
);

// 8. Get group details
router.get(
    "/:groupId",
    authenticate,
    getGroupById
);

// 9. Update group
router.patch(
    "/:groupId",
    authenticate,
    updateGroup
);

// 10. Delete group
router.delete(
    "/:groupId",
    authenticate,
    deleteGroup
);

export default router;