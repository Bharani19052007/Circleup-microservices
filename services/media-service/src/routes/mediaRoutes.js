import validateImage from "../middleware/validateImage.js";
import express from "express";
import upload from "../middleware/uploadMiddleware.js";
import {
    uploadMedia,
    getGroupMediaController,
    downloadMediaController,
    deleteMediaController,
    getGroupStorageUsageController
} from "../controllers/mediaController.js";

const router = express.Router();

router.post(
    "/upload",
    upload.single("image"),
    validateImage,
    uploadMedia
);

router.get(
    "/group/:groupId",
    getGroupMediaController
);

router.get(
    "/download/:mediaId",
    downloadMediaController
);


router.delete(
    "/:mediaId",
    deleteMediaController
);

router.get(
    "/group/:groupId/storage",
    getGroupStorageUsageController
);

export default router;
