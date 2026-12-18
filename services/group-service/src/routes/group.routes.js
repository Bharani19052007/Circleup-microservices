
import express from "express";

import { authenticate }
    from "../middleware/auth.middleware.js";

import {
    createGroup,
    getMyGroups,
    getGroupById,
    updateGroup,
    deleteGroup,
    getGroupMembers
} from "../controllers/group.controller.js";

import {
    createInvitation
} from "../controllers/invitation.controller.js";

const router = express.Router();

// Create group
router.post("/", authenticate, createGroup);

// Get my groups
router.get("/", authenticate, getMyGroups);

// Get group members
router.get(
    "/:groupId/members",
    authenticate,
    getGroupMembers
);

// Create group invitation
router.post(
    "/:groupId/invitations",
    authenticate,
    createInvitation
);

// Get group details
router.get(
    "/:groupId",
    authenticate,
    getGroupById
);

// Update group
router.patch(
    "/:groupId",
    authenticate,
    updateGroup
);

// Delete group
router.delete(
    "/:groupId",
    authenticate,
    deleteGroup
);

export default router;
