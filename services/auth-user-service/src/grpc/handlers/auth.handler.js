
import {
    getUserProfile,
    getUsersByIds
} from "../../services/auth.service.js";

const getUserProfileHandler = async (call, callback) => {
    try {
        const userId = call.request.user_id;

        if (!userId) {
            return callback({
                code: 3,
                message: "User ID is required"
            });
        }

        const profileData = await getUserProfile(userId);

        return callback(null, {
            profile: profileData
        });

    } catch (error) {
        console.error("GetUserProfile gRPC error:", error.message);

        return callback({
            code: 5,
            message: "User profile not found"
        });
    }
};

const getUsersByIdsHandler = async (call, callback) => {
    try {
        const userIds = call.request.user_ids;

        if (!userIds || userIds.length === 0) {
            return callback({
                code: 3,
                message: "At least one user ID is required"
            });
        }

        const profilesData = await getUsersByIds(userIds);

        return callback(null, {
            profiles: profilesData
        });

    } catch (error) {
        console.error("GetUsersByIds gRPC error:", error.message);

        return callback({
            code: 13,
            message: "Failed to retrieve user profiles"
        });
    }
};

export {
    getUserProfileHandler,
    getUsersByIdsHandler
};
