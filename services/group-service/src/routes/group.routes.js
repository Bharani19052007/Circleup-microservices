
import express from "express";

import { authenticate } from "../middleware/auth.middleware.js";

import { createGroup } from "../controllers/group.controller.js";

const router = express.Router();

router.post("/", authenticate, createGroup);

export default router;
