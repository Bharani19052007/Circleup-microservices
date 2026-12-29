import * as defaultGroupClient from "../grpc/groupClient.js";
import * as defaultMediaService from "../services/mediaService.js";
import { AppError, isValidUuid, normalizeUuid } from "../utils/grpcUtils.js";

function sendAuthzError(res, error, fallbackMessage) {
    if (error instanceof AppError) {
        if (error.statusCode === 400) {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        if (error.statusCode === 401) {
            return res.status(401).json({
                success: false,
                message: "Invalid or expired access token"
            });
        }

        if (error.statusCode === 403) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to perform this action"
            });
        }

        if (error.statusCode === 404) {
            return res.status(404).json({
                success: false,
                message: error.message
            });
        }

        if (error.statusCode === 503 || error.statusCode === 504) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }
    }

    console.error("Media authorization error:", error?.code || error?.name || "AUTHZ_ERROR");
    return res.status(502).json({
        success: false,
        message: fallbackMessage
    });
}

function requireUserContext(req, res) {
    const userId = req.user?.id;
    const token = req.token;

    if (!userId || !isValidUuid(userId) || typeof token !== "string" || !token.trim()) {
        res.status(401).json({
            success: false,
            message: "Authentication required"
        });
        return null;
    }

    return {
        userId: normalizeUuid(userId),
        token
    };
}

/**
 * Create Media REST authorization middlewares backed by Group Service gRPC and media ownership checks.
 */
export function createMediaAuthorization(deps = {}) {
    const groupClient = deps.groupClient ?? defaultGroupClient;
    const mediaService = deps.mediaService ?? defaultMediaService;

    const authorizeGroupAccess = (permission, { validateUploadBody = false } = {}) => {
        return async (req, res, next) => {
            try {
                const userCtx = requireUserContext(req, res);
                if (!userCtx) {
                    return;
                }

                const rawGroupId = req.params?.groupId ?? req.body?.groupId;
                if (!isValidUuid(rawGroupId)) {
                    return res.status(400).json({
                        success: false,
                        message: "Valid group ID is required"
                    });
                }

                if (validateUploadBody && req.body?.uploadedBy !== undefined && req.body.uploadedBy !== "") {
                    if (!isValidUuid(req.body.uploadedBy)) {
                        return res.status(400).json({
                            success: false,
                            message: "Valid uploader ID is required"
                        });
                    }

                    if (normalizeUuid(req.body.uploadedBy) !== userCtx.userId) {
                        return res.status(403).json({
                            success: false,
                            message: "Uploader identity does not match authenticated user"
                        });
                    }
                }

                const groupId = normalizeUuid(rawGroupId);
                const permResult = await groupClient.checkGroupPermission(
                    groupId,
                    userCtx.userId,
                    permission,
                    userCtx.token,
                    { requestId: req.requestId }
                );

                if (permResult?.allowed !== true) {
                    return res.status(403).json({
                        success: false,
                        message: "You are not authorized to access media for this group"
                    });
                }

                req.authorizedGroupId = groupId;
                return next();
            } catch (error) {
                return sendAuthzError(res, error, "Unable to verify group authorization");
            }
        };
    };

    const authorizeMediaDownload = async (req, res, next) => {
        try {
            const userCtx = requireUserContext(req, res);
            if (!userCtx) {
                return;
            }

            const rawMediaId = req.params?.mediaId;
            if (!isValidUuid(rawMediaId)) {
                return res.status(400).json({
                    success: false,
                    message: "Valid media ID is required"
                });
            }

            const mediaId = normalizeUuid(rawMediaId);
            const media = await mediaService.getMediaById(mediaId);
            if (!media) {
                return res.status(404).json({
                    success: false,
                    message: "Media not found"
                });
            }

            const permResult = await groupClient.checkGroupPermission(
                media.group_id,
                userCtx.userId,
                "MEDIA_VIEW",
                userCtx.token,
                { requestId: req.requestId }
            );

            if (permResult?.allowed !== true) {
                return res.status(403).json({
                    success: false,
                    message: "You are not authorized to access this media"
                });
            }

            req.mediaRecord = media;
            return next();
        } catch (error) {
            return sendAuthzError(res, error, "Unable to verify media access");
        }
    };

    const authorizeMediaDelete = async (req, res, next) => {
        try {
            const userCtx = requireUserContext(req, res);
            if (!userCtx) {
                return;
            }

            const rawMediaId = req.params?.mediaId;
            if (!isValidUuid(rawMediaId)) {
                return res.status(400).json({
                    success: false,
                    message: "Valid media ID is required"
                });
            }

            const mediaId = normalizeUuid(rawMediaId);
            const media = await mediaService.getMediaById(mediaId);
            if (!media) {
                return res.status(404).json({
                    success: false,
                    message: "Media not found"
                });
            }

            const membership = await groupClient.checkMembership(
                media.group_id,
                userCtx.userId,
                userCtx.token,
                { requestId: req.requestId }
            );

            if (membership?.is_member !== true) {
                return res.status(403).json({
                    success: false,
                    message: "You are not a member of this group"
                });
            }

            const isUploader = isValidUuid(media.uploaded_by) &&
                normalizeUuid(media.uploaded_by) === userCtx.userId;

            if (!isUploader) {
                const permResult = await groupClient.checkGroupPermission(
                    media.group_id,
                    userCtx.userId,
                    "MEDIA_DELETE",
                    userCtx.token,
                    { requestId: req.requestId }
                );

                if (permResult?.allowed !== true) {
                    return res.status(403).json({
                        success: false,
                        message: "You are not authorized to delete this media"
                    });
                }
            }

            req.mediaRecord = media;
            return next();
        } catch (error) {
            return sendAuthzError(res, error, "Unable to verify media deletion permissions");
        }
    };

    return {
        authorizeGroupMediaView: authorizeGroupAccess("MEDIA_VIEW"),
        authorizeMediaUpload: authorizeGroupAccess("MEDIA_UPLOAD", { validateUploadBody: true }),
        authorizeMediaDownload,
        authorizeMediaDelete
    };
}

const defaultAuthorization = createMediaAuthorization();

export const {
    authorizeGroupMediaView,
    authorizeMediaUpload,
    authorizeMediaDownload,
    authorizeMediaDelete
} = defaultAuthorization;
