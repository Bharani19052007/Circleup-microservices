import * as defaultMediaService from "../services/mediaService.js";
import { AppError, isValidUuid, normalizeUuid } from "../utils/grpcUtils.js";

/**
 * Create Media REST controllers with optional service injection for testing.
 */
export function createMediaControllers(mediaService = defaultMediaService) {
    const uploadMedia = async (req, res) => {
        try {
            const file = req.file;
            const userId = req.user?.id;
            const rawGroupId = req.authorizedGroupId ?? req.body?.groupId;

            if (!userId || !isValidUuid(userId)) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required"
                });
            }

            if (!file) {
                return res.status(400).json({
                    success: false,
                    message: "Please upload an image"
                });
            }

            if (!isValidUuid(rawGroupId)) {
                return res.status(400).json({
                    success: false,
                    message: "Valid group ID is required"
                });
            }

            const normalizedUserId = normalizeUuid(userId);
            if (req.body?.uploadedBy !== undefined && req.body.uploadedBy !== "") {
                if (!isValidUuid(req.body.uploadedBy)) {
                    return res.status(400).json({
                        success: false,
                        message: "Valid uploader ID is required"
                    });
                }
                if (normalizeUuid(req.body.uploadedBy) !== normalizedUserId) {
                    return res.status(403).json({
                        success: false,
                        message: "Uploader identity does not match authenticated user"
                    });
                }
            }

            const result = await mediaService.uploadImage(
                file,
                normalizeUuid(rawGroupId),
                normalizedUserId
            );

            return res.status(201).json({
                success: true,
                message: "Image uploaded successfully",
                data: result
            });
        } catch (error) {
            console.error("Upload error:", error?.code || error?.name || "UPLOAD_ERROR");

            if (error?.message === "Group storage limit exceeded") {
                return res.status(413).json({
                    success: false,
                    message: error.message
                });
            }

            return res.status(500).json({
                success: false,
                message: "Unable to upload image"
            });
        }
    };

    const getGroupMediaController = async (req, res) => {
        try {
            if (!req.user?.id) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required"
                });
            }

            const { groupId } = req.params;
            if (!isValidUuid(groupId)) {
                return res.status(400).json({
                    success: false,
                    message: "Valid group ID is required"
                });
            }

            const media = await mediaService.getGroupMedia(normalizeUuid(groupId));

            return res.status(200).json({
                success: true,
                message: "Group media fetched successfully",
                count: media.length,
                data: media
            });
        } catch (error) {
            console.error("Fetch group media error:", error?.code || error?.name || "FETCH_MEDIA_ERROR");

            return res.status(500).json({
                success: false,
                message: "Unable to fetch group media"
            });
        }
    };

    const downloadMediaController = async (req, res) => {
        try {
            if (!req.user?.id) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required"
                });
            }

            const { mediaId } = req.params;
            if (!isValidUuid(mediaId)) {
                return res.status(400).json({
                    success: false,
                    message: "Valid media ID is required"
                });
            }

            const result = await mediaService.getMediaDownloadUrl(
                normalizeUuid(mediaId),
                req.mediaRecord ?? null
            );

            return res.status(200).json({
                success: true,
                message: "Download URL generated successfully",
                data: result
            });
        } catch (error) {
            console.error("Download error:", error?.code || error?.name || "DOWNLOAD_ERROR");

            if (error instanceof AppError && error.statusCode === 404) {
                return res.status(404).json({
                    success: false,
                    message: "Media not found"
                });
            }

            return res.status(500).json({
                success: false,
                message: "Unable to generate download URL"
            });
        }
    };

    const deleteMediaController = async (req, res) => {
        try {
            if (!req.user?.id) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required"
                });
            }

            const { mediaId } = req.params;
            if (!isValidUuid(mediaId)) {
                return res.status(400).json({
                    success: false,
                    message: "Valid media ID is required"
                });
            }

            const result = await mediaService.deleteMedia(
                normalizeUuid(mediaId),
                req.mediaRecord ?? null
            );

            return res.status(200).json({
                success: true,
                message: "Image deleted successfully",
                data: result
            });
        } catch (error) {
            console.error("Delete error:", error?.code || error?.name || "DELETE_ERROR");

            if (error instanceof AppError && error.statusCode === 404) {
                return res.status(404).json({
                    success: false,
                    message: "Media not found"
                });
            }

            return res.status(500).json({
                success: false,
                message: "Unable to delete image"
            });
        }
    };

    const getGroupStorageUsageController = async (req, res) => {
        try {
            if (!req.user?.id) {
                return res.status(401).json({
                    success: false,
                    message: "Authentication required"
                });
            }

            const { groupId } = req.params;
            if (!isValidUuid(groupId)) {
                return res.status(400).json({
                    success: false,
                    message: "Valid group ID is required"
                });
            }

            const result = await mediaService.getGroupStorageUsage(normalizeUuid(groupId));

            return res.status(200).json({
                success: true,
                message: "Group storage usage fetched successfully",
                data: result
            });
        } catch (error) {
            console.error("Storage usage error:", error?.code || error?.name || "STORAGE_ERROR");

            return res.status(500).json({
                success: false,
                message: "Unable to fetch group storage usage"
            });
        }
    };

    return {
        uploadMedia,
        getGroupMediaController,
        downloadMediaController,
        deleteMediaController,
        getGroupStorageUsageController
    };
}

const defaultControllers = createMediaControllers();

export const {
    uploadMedia,
    getGroupMediaController,
    downloadMediaController,
    deleteMediaController,
    getGroupStorageUsageController
} = defaultControllers;
