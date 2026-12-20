import express from "express";
import { authenticate } from "../middleware/auth.middleware.js";
import * as controller from "../controllers/groupSettings.controller.js";

const router = express.Router();
router.patch("/:groupId/transfer-ownership", authenticate, controller.transferOwnership);
router.get("/:groupId/storage", authenticate, controller.getStorage);
router.patch("/:groupId/storage", authenticate, controller.setLimit);
export default router;
