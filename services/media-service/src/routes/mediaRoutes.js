
import express from "express";
import upload from "../middleware/uploadMiddleware.js";
import { uploadMedia } from "../controllers/mediaController.js";

const router = express.Router();

router.post(
    "/upload",
    upload.single("image"),
    uploadMedia
);

export default router;
