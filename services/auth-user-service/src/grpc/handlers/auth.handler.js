import grpc from "@grpc/grpc-js";
import {
    getUserProfile,
    getUsersByIds,
    getUserDetails,
    checkUserStatus
} from "../../services/auth.service.js";
import {
    AppError,
    MAX_BATCH_SIZE,
    isValidUuid,
    normalizeUuid
} from "../../utils/errors.js";

const TRANSIENT_ERROR_CODES = new Set([
    "PGRST000",
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN"
]);

const isUnavailableError = (error) => {
    if (!error) {
        return false;
    }

    if (
        error.status === 503 ||
        (typeof error.status === "number" && error.status >= 500)
    ) {
        return true;
    }

    if (
        TRANSIENT_ERROR_CODES.has(error.code) ||
        TRANSIENT_ERROR_CODES.has(error.cause?.code)
    ) {
        return true;
    }

    if (
        typeof error.message === "string" &&
        error.message.includes("fetch failed")
    ) {
        return true;
    }

    return false;
};

const handleGrpcError = (handlerName, error, callback, fallbackMessage) => {
    const safeErrorTag = error?.code || error?.name || "UNKNOWN_ERROR";
    console.error(`${handlerName} gRPC error:`, safeErrorTag);

    if (error instanceof AppError) {
        if (error.statusCode === 400) {
            return callback({
                code: grpc.status.INVALID_ARGUMENT,
                message: error.message
            });
        }

        if (error.statusCode === 404) {
            return callback({
                code: grpc.status.NOT_FOUND,
                message: error.message
            });
        }

        if (error.statusCode === 503 || error.statusCode === 504) {
            return callback({
                code: grpc.status.UNAVAILABLE,
                message: "User service temporarily unavailable"
            });
        }
    }

    if (isUnavailableError(error)) {
        return callback({
            code: grpc.status.UNAVAILABLE,
            message: "User service temporarily unavailable"
        });
    }

    return callback({
        code: grpc.status.INTERNAL,
        message: fallbackMessage
    });
};

const createAuthHandlers = (serviceDeps = {}) => {
    const fetchUserProfile = serviceDeps.getUserProfile ?? getUserProfile;
    const fetchUsersByIds = serviceDeps.getUsersByIds ?? getUsersByIds;
    const fetchUserDetails = serviceDeps.getUserDetails ?? getUserDetails;
    const fetchUserStatus = serviceDeps.checkUserStatus ?? checkUserStatus;

    const getUserProfileHandler = async (call, callback) => {
        try {
            const rawUserId = call.request?.user_id;

            if (!isValidUuid(rawUserId)) {
                return callback({
                    code: grpc.status.INVALID_ARGUMENT,
                    message: "Valid user ID is required"
                });
            }

            const profileData = await fetchUserProfile(normalizeUuid(rawUserId));

            return callback(null, {
                profile: profileData
            });
        } catch (error) {
            return handleGrpcError(
                "GetUserProfile",
                error,
                callback,
                "Failed to retrieve user profile"
            );
        }
    };

    const getUsersByIdsHandler = async (call, callback) => {
        try {
            const rawUserIds = call.request?.user_ids;

            if (!Array.isArray(rawUserIds) || rawUserIds.length === 0) {
                return callback({
                    code: grpc.status.INVALID_ARGUMENT,
                    message: "At least one user ID is required"
                });
            }

            if (rawUserIds.length > MAX_BATCH_SIZE) {
                return callback({
                    code: grpc.status.INVALID_ARGUMENT,
                    message: `A maximum of ${MAX_BATCH_SIZE} user IDs may be requested at once`
                });
            }

            const normalizedIds = [];
            const seen = new Set();

            for (const rawId of rawUserIds) {
                if (!isValidUuid(rawId)) {
                    return callback({
                        code: grpc.status.INVALID_ARGUMENT,
                        message: "All user IDs must be valid UUIDs"
                    });
                }

                const normalized = normalizeUuid(rawId);
                if (!seen.has(normalized)) {
                    seen.add(normalized);
                    normalizedIds.push(normalized);
                }
            }

            const profilesData = await fetchUsersByIds(normalizedIds);

            return callback(null, {
                profiles: profilesData
            });
        } catch (error) {
            return handleGrpcError(
                "GetUsersByIds",
                error,
                callback,
                "Failed to retrieve user profiles"
            );
        }
    };

    const getUserDetailsHandler = async (call, callback) => {
        try {
            const rawUserId = call.request?.user_id;

            if (!isValidUuid(rawUserId)) {
                return callback({
                    code: grpc.status.INVALID_ARGUMENT,
                    message: "Valid user ID is required"
                });
            }

            const user = await fetchUserDetails(normalizeUuid(rawUserId));

            if (!user) {
                return callback({
                    code: grpc.status.NOT_FOUND,
                    message: "User not found"
                });
            }

            return callback(null, user);
        } catch (error) {
            return handleGrpcError(
                "GetUserDetails",
                error,
                callback,
                "Failed to retrieve user details"
            );
        }
    };

    const checkUserStatusHandler = async (call, callback) => {
        try {
            const rawUserId = call.request?.user_id;

            if (!isValidUuid(rawUserId)) {
                return callback({
                    code: grpc.status.INVALID_ARGUMENT,
                    message: "Valid user ID is required"
                });
            }

            const status = await fetchUserStatus(normalizeUuid(rawUserId));

            return callback(null, status);
        } catch (error) {
            return handleGrpcError(
                "CheckUserStatus",
                error,
                callback,
                "Failed to check user status"
            );
        }
    };

    return {
        getUserProfileHandler,
        getUsersByIdsHandler,
        getUserDetailsHandler,
        checkUserStatusHandler
    };
};

const {
    getUserProfileHandler,
    getUsersByIdsHandler,
    getUserDetailsHandler,
    checkUserStatusHandler
} = createAuthHandlers();

export {
    createAuthHandlers,
    getUserProfileHandler,
    getUsersByIdsHandler,
    getUserDetailsHandler,
    checkUserStatusHandler
};
