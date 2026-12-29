import express from "express";
import upload from "../middleware/uploadMiddleware.js";
import validateImage from "../middleware/validateImage.js";
import defaultAuthenticateUser from "../middleware/auth.middleware.js";
import {
    authorizeGroupMediaView as defaultAuthorizeGroupMediaView,
    authorizeMediaUpload as defaultAuthorizeMediaUpload,
    authorizeMediaDownload as defaultAuthorizeMediaDownload,
    authorizeMediaDelete as defaultAuthorizeMediaDelete
} from "../middleware/authorization.middleware.js";
import {
    uploadMedia as defaultUploadMedia,
    getGroupMediaController as defaultGetGroupMediaController,
    downloadMediaController as defaultDownloadMediaController,
    deleteMediaController as defaultDeleteMediaController,
    getGroupStorageUsageController as defaultGetGroupStorageUsageController
} from "../controllers/mediaController.js";

/**
 * Create Media REST router with optional dependency overrides for isolated security tests.
 */
export function createMediaRouter(deps = {}) {
    const router = express.Router();
    const authenticateUser = deps.authenticateUser ?? defaultAuthenticateUser;
    const authorization = deps.authorization ?? {
        authorizeGroupMediaView: defaultAuthorizeGroupMediaView,
        authorizeMediaUpload: defaultAuthorizeMediaUpload,
        authorizeMediaDownload: defaultAuthorizeMediaDownload,
        authorizeMediaDelete: defaultAuthorizeMediaDelete
    };
    const controllers = deps.controllers ?? {
        uploadMedia: defaultUploadMedia,
        getGroupMediaController: defaultGetGroupMediaController,
        downloadMediaController: defaultDownloadMediaController,
        deleteMediaController: defaultDeleteMediaController,
        getGroupStorageUsageController: defaultGetGroupStorageUsageController
    };

    router.post(
        "/upload",
        authenticateUser,
        upload.single("image"),
        authorization.authorizeMediaUpload,
        validateImage,
        controllers.uploadMedia
    );

    router.get(
        "/group/:groupId/storage",
        authenticateUser,
        authorization.authorizeGroupMediaView,
        controllers.getGroupStorageUsageController
    );

    router.get(
        "/group/:groupId",
        authenticateUser,
        authorization.authorizeGroupMediaView,
        controllers.getGroupMediaController
    );

    router.get(
        "/download/:mediaId",
        authenticateUser,
        authorization.authorizeMediaDownload,
        controllers.downloadMediaController
    );

    router.delete(
        "/:mediaId",
        authenticateUser,
        authorization.authorizeMediaDelete,
        controllers.deleteMediaController
    );

    return router;
}

const router = createMediaRouter();

export default router;
