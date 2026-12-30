import supabase, { supabaseAuth } from "../config/supabase.js";
import { createClient } from "@supabase/supabase-js";
import { stopUserLocationSharing } from "../grpc/client/location.client.js";
import { checkUserHasPendingPayments } from "../grpc/client/payment.client.js";
import {
    AppError,
    MAX_BATCH_SIZE,
    isValidUuid,
    normalizeUuid
} from "../utils/errors.js";

const PERMANENT_SUSPENSION_BAN_DURATION = "876000h";
const registerUser = async (email, password) => {
    const { data, error } = await supabaseAuth.auth.signUp({
        email: email,
        password: password
    });
    if (error) {
        throw error;
    }
    return data;
}
const loginUser = async (email, password) => {
    const { data, error } = await supabaseAuth.auth.signInWithPassword({
        email: email,
        password: password
    });
    if (error) {
        if (error.code === "user_banned") {
            throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
        }
        throw error;
    }
    if (data?.user?.id) {
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("status")
            .eq("id", data.user.id)
            .maybeSingle();

        if (profileError) {
            throw profileError;
        }
        if (profile?.status === "suspended") {
            throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
        }
    }
    return data;
}
const getUserProfile = async (userId, deps = {}) => {
    const dbClient = deps.dbClient ?? supabase;

    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    const normalizedUserId = normalizeUuid(userId);

    const { data, error } = await dbClient
        .from("profiles")
        .select("id,email,role,full_name,username,bio,avatar_url,created_at")
        .eq("id", normalizedUserId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    if (!data) {
        throw new AppError(404, "USER_NOT_FOUND", "User profile not found");
    }

    return data;
};
const ALLOWED_PROFILE_UPDATE_FIELDS = [
    "full_name",
    "username",
    "bio",
    "avatar_url"
];

const PROFILE_FIELD_MAX_LENGTHS = {
    full_name: 120,
    username: 64,
    bio: 500,
    avatar_url: 2048
};

const isSafeHttpUrl = (value) => {
    try {
        const parsed = new URL(value);
        return parsed.protocol === "https:" || parsed.protocol === "http:";
    } catch {
        return false;
    }
};

const extractJwtAmrMethods = (jwtToken) => {
    if (typeof jwtToken !== "string") {
        return [];
    }

    const parts = jwtToken.split(".");
    if (parts.length !== 3) {
        return [];
    }

    try {
        const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        if (!Array.isArray(payload?.amr)) {
            return [];
        }

        return payload.amr
            .map((entry) => (typeof entry === "string" ? entry : entry?.method))
            .filter((method) => typeof method === "string")
            .map((method) => method.toLowerCase());
    } catch {
        return [];
    }
};

const getPasswordResetRedirectUrl = (env = process.env) => {
    const explicit = env.PASSWORD_RESET_REDIRECT_URL?.trim();
    const frontendOrigin = env.FRONTEND_ORIGIN?.trim().replace(/\/+$/, "");
    const candidate = explicit || (frontendOrigin ? `${frontendOrigin}/reset-password` : "");
    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";

    if (!candidate) {
        if (isProd) {
            throw new AppError(500, "CONFIG_ERROR", "Password reset redirect URL is not configured");
        }
        return "http://localhost:5173/reset-password";
    }

    let parsed;
    try {
        parsed = new URL(candidate);
    } catch {
        throw new AppError(500, "CONFIG_ERROR", "Invalid password reset redirect URL configuration");
    }

    const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (isProd && parsed.protocol !== "https:" && !isLoopback) {
        throw new AppError(500, "CONFIG_ERROR", "Password reset redirect URL must use HTTPS in production");
    }

    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new AppError(500, "CONFIG_ERROR", "Invalid password reset redirect URL protocol");
    }

    return parsed.toString();
};

const updateProfile = async (userId, profileData) => {
    const sanitizedData = {};
    for (const field of ALLOWED_PROFILE_UPDATE_FIELDS) {
        if (profileData && Object.prototype.hasOwnProperty.call(profileData, field)) {
            const rawValue = profileData[field];
            if (rawValue === null) {
                sanitizedData[field] = null;
                continue;
            }
            if (typeof rawValue !== "string") {
                throw new AppError(400, "INVALID_PROFILE_FIELD", `${field} must be a string or null`);
            }
            const trimmed = rawValue.trim();
            if (trimmed.length > PROFILE_FIELD_MAX_LENGTHS[field]) {
                throw new AppError(
                    400,
                    "INVALID_PROFILE_FIELD",
                    `${field} cannot exceed ${PROFILE_FIELD_MAX_LENGTHS[field]} characters`
                );
            }
            if (field === "avatar_url" && trimmed && !isSafeHttpUrl(trimmed)) {
                throw new AppError(400, "INVALID_PROFILE_FIELD", "avatar_url must use http or https");
            }
            sanitizedData[field] = trimmed;
        }
    }
    if (Object.keys(sanitizedData).length === 0) {
        throw new AppError(400, "NO_VALID_PROFILE_FIELDS", "No valid profile fields provided for update");
    }
    const { data, error } = await supabase
        .from("profiles")
        .update(sanitizedData)
        .eq("id", userId)
        .select("id,email,role,full_name,username,bio,avatar_url,created_at")
        .single();
    if (error) {
        throw error;
    }
    return data;
}
const logoutUser = async (token) => {
    const { data, error } = await supabase.auth.admin.signOut(token, "local");
    if (error) {
        throw error;
    }
    return data;
}
const refreshUserSession = async (refreshToken) => {
    const supaclient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    });
    const { data, error } = await supaclient.auth.refreshSession({
        refresh_token: refreshToken
    })
    if (error) {
        if (error.code === "user_banned") {
            throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
        }
        throw error;
    }
    if (data?.user?.id) {
        const { data: profile, error: profileError } = await supabase
            .from("profiles")
            .select("status")
            .eq("id", data.user.id)
            .maybeSingle();

        if (profileError) {
            throw profileError;
        }
        if (profile?.status === "suspended") {
            throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
        }
    }
    return data;
}
const verifyCurrentPassword = async (email, currentPassword) => {
    const supaclient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    });
    const { data, error } = await supaclient.auth.signInWithPassword({
        email: email,
        password: currentPassword
    });
    if (error) {
        throw error;
    }
    return data;
}
const changePassword = async (email, currentPassword, newPassword) => {
    const supaclient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    });
    const { data, error } = await supaclient.auth.signInWithPassword({
        email: email,
        password: currentPassword
    });
    if (error) {
        throw error;
    }
    const { data: updateData, error: updateError } = await supaclient.auth.updateUser({
        password: newPassword
    });
    if (updateError) {
        throw updateError;
    }
    if (data?.session?.access_token) {
        const { error: revokeError } = await supabase.auth.admin.signOut(
            data.session.access_token,
            "others"
        );
        if (revokeError) {
            console.warn("Session revocation after password change failed:", revokeError.code || revokeError.message);
        }
    }
    return updateData;
}
const sendPasswordResetEmail = async (email) => {
    const redirectTo = getPasswordResetRedirectUrl();
    const supaclient = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY, {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    });
    const { data, error } = await supaclient.auth.resetPasswordForEmail(email, {
        redirectTo
    });
    if (error) {
        throw error;
    }
    return data;
}
const resetUserPassword = async (access_token, refresh_token, new_password, deps = {}) => {
    const supaclient = deps.authClient ?? createClient(
        process.env.SUPABASE_URL,
        process.env.SUPABASE_PUBLISHABLE_KEY,
        {
            auth: {
                persistSession: false,
                autoRefreshToken: false
            }
        }
    );
    const dbClient = deps.dbClient ?? supabase;
    const { data: sessionData, error: sessionError } = await supaclient.auth.setSession({
        access_token,
        refresh_token
    });
    if (sessionError) {
        throw sessionError;
    }

    const sessionUserId = sessionData?.user?.id;
    const verifiedToken = sessionData?.session?.access_token ?? access_token;
    const amrMethods = extractJwtAmrMethods(verifiedToken);

    if (!amrMethods.includes("recovery") && !amrMethods.includes("otp")) {
        throw new AppError(403, "RECOVERY_SESSION_REQUIRED", "A valid password recovery session is required");
    }

    if (sessionUserId) {
        const { data: profile, error: profileError } = await dbClient
            .from("profiles")
            .select("status")
            .eq("id", sessionUserId)
            .maybeSingle();

        if (profileError) {
            throw profileError;
        }
        if (profile?.status === "suspended") {
            throw new AppError(403, "ACCOUNT_SUSPENDED", "Account is suspended");
        }
    }

    const { data, error } = await supaclient.auth.updateUser({
        password: new_password
    });
    if (error) {
        throw error;
    }
    if (verifiedToken) {
        const { error: revokeError } = await dbClient.auth.admin.signOut(verifiedToken, "others");
        if (revokeError) {
            console.warn("Session revocation after password reset failed:", revokeError.code || revokeError.message);
        }
    }
    return data;
};
const getUsersByIds = async (userIds, deps = {}) => {
    const dbClient = deps.dbClient ?? supabase;

    if (!Array.isArray(userIds) || userIds.length === 0) {
        throw new AppError(400, "INVALID_USER_ID", "At least one user ID is required");
    }

    if (userIds.length > MAX_BATCH_SIZE) {
        throw new AppError(
            400,
            "INVALID_BATCH_SIZE",
            `A maximum of ${MAX_BATCH_SIZE} user IDs may be requested at once`
        );
    }

    const normalizedIds = [];
    const seen = new Set();

    for (const rawId of userIds) {
        if (!isValidUuid(rawId)) {
            throw new AppError(400, "INVALID_USER_ID", "All user IDs must be valid UUIDs");
        }

        const normalized = normalizeUuid(rawId);
        if (!seen.has(normalized)) {
            seen.add(normalized);
            normalizedIds.push(normalized);
        }
    }

    const { data, error } = await dbClient
        .from("profiles")
        .select("id,email,role,full_name,username,bio,avatar_url,created_at")
        .in("id", normalizedIds);

    if (error) {
        throw error;
    }

    return data ?? [];
};
const isMissingRpcError = (error) => {
    return error?.code === "PGRST202" || error?.code === "42883";
};

const isLastAdminLockoutError = (error) => {
    return (
        error?.message?.includes("LAST_ADMIN_LOCKOUT") ||
        error?.details?.includes("LAST_ADMIN_LOCKOUT") ||
        error?.hint?.includes("LAST_ADMIN_LOCKOUT")
    );
};

const getTargetAccountOrThrow = async (userId, dbClient = supabase) => {
    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid target user ID");
    }

    const normalizedUserId = userId.trim();

    const [profileResult, authResult] = await Promise.all([
        dbClient
            .from("profiles")
            .select("id, role, status, suspended_at")
            .eq("id", normalizedUserId)
            .maybeSingle(),
        dbClient.auth.admin.getUserById(normalizedUserId)
    ]);

    if (profileResult.error) {
        throw new AppError(
            500,
            "PROFILE_LOOKUP_FAILED",
            "Failed to inspect target account profile"
        );
    }

    const authUserNotFound =
        authResult.error?.status === 404 ||
        authResult.error?.code === "user_not_found";

    if (authResult.error && !authUserNotFound) {
        throw new AppError(
            502,
            "AUTH_LOOKUP_FAILED",
            "Failed to inspect target authentication record"
        );
    }

    if (!profileResult.data || !authResult.data?.user) {
        throw new AppError(404, "USER_NOT_FOUND", "Target user not found");
    }

    return {
        userId: normalizedUserId,
        profile: profileResult.data,
        authUser: authResult.data.user
    };
};

const assertNotLastActiveAdmin = async (dbClient, targetUserId, profile) => {
    if (typeof dbClient.rpc === "function") {
        const { error: rpcError } = await dbClient.rpc(
            "assert_admin_action_allowed",
            { p_target_user_id: targetUserId }
        );

        if (!rpcError) {
            return;
        }

        if (isLastAdminLockoutError(rpcError)) {
            throw new AppError(
                409,
                "LAST_ADMIN_LOCKOUT",
                "Cannot suspend or delete the last active administrator account"
            );
        }

        if (!isMissingRpcError(rpcError)) {
            throw new AppError(
                500,
                "ADMIN_GUARD_FAILED",
                "Failed to verify administrator lockout protection"
            );
        }

        console.warn(
            "Transactional RPC assert_admin_action_allowed not installed; apply migration 002_last_admin_protection.sql."
        );
    }

    if (profile.role === "admin" && profile.status === "active") {
        const { count, error: countError } = await dbClient
            .from("profiles")
            .select("id", { count: "exact", head: true })
            .eq("role", "admin")
            .eq("status", "active")
            .neq("id", targetUserId);

        if (countError) {
            throw new AppError(
                500,
                "ADMIN_GUARD_FAILED",
                "Failed to verify active administrator count"
            );
        }

        if (!count || count < 1) {
            throw new AppError(
                409,
                "LAST_ADMIN_LOCKOUT",
                "Cannot suspend or delete the last active administrator account"
            );
        }
    }
};

const deleteAccount = async (userId, deps = {}) => {
    const dbClient = deps.dbClient ?? supabase;
    const stopLocationSharing = deps.stopLocationSharing ?? stopUserLocationSharing;

    const { userId: targetUserId, profile } = await getTargetAccountOrThrow(
        userId,
        dbClient
    );

    await assertNotLastActiveAdmin(dbClient, targetUserId, profile);

    const enforcePendingPayments = Boolean(
        deps.checkPendingPayments ||
        process.env.AUTH_LIFECYCLE_PAYMENT_ENABLED?.trim().toLowerCase() === "true" ||
        process.env.AUTH_ENFORCE_PENDING_PAYMENTS_ON_DELETE?.trim().toLowerCase() === "true"
    );
    if (enforcePendingPayments) {
        const checkPending = deps.checkPendingPayments ?? checkUserHasPendingPayments;
        const pendingStatus = await checkPending(targetUserId, null, { requestId: deps.requestId });
        if (pendingStatus?.hasPending) {
            throw new AppError(
                409,
                "PENDING_PAYMENTS_EXIST",
                "Cannot delete account while pending payment requests or refunds remain"
            );
        }
    }

    const locationCleanup = deps.requestId
        ? await stopLocationSharing(targetUserId, "ACCOUNT_DELETION", { requestId: deps.requestId })
        : await stopLocationSharing(targetUserId, "ACCOUNT_DELETION");

    const { error: deleteError } = await dbClient.auth.admin.deleteUser(targetUserId);
    if (deleteError) {
        if (isLastAdminLockoutError(deleteError)) {
            throw new AppError(
                409,
                "LAST_ADMIN_LOCKOUT",
                "Cannot delete the last active administrator account"
            );
        }

        // GoTrue masks Postgres trigger errors as "Database error deleting user" (500).
        // Re-check the DB admin guard to distinguish a concurrent last-admin trigger block.
        await assertNotLastActiveAdmin(dbClient, targetUserId, profile);

        throw new AppError(
            502,
            "ACCOUNT_DELETE_FAILED",
            "Location sharing was stopped, but account deletion failed. Retry deletion to complete cleanup.",
            { retryable: true, locationCleanupCompleted: true }
        );
    }

    const { data: remainingProfile, error: verifyError } = await dbClient
        .from("profiles")
        .select("id")
        .eq("id", targetUserId)
        .maybeSingle();

    if (verifyError || remainingProfile) {
        throw new AppError(
            500,
            "PROFILE_CASCADE_INCOMPLETE",
            "Authentication account deleted, but profile cleanup verification failed.",
            { retryable: false }
        );
    }

    return {
        userId: targetUserId,
        deleted: true,
        profileDeleted: true,
        locationCleanup
    };
};

const suspendProfileRecord = async (dbClient, targetUserId, profile, suspendedAt) => {
    if (typeof dbClient.rpc === "function") {
        const { data: rpcData, error: rpcError } = await dbClient.rpc(
            "suspend_profile_guarded",
            {
                p_target_user_id: targetUserId,
                p_suspended_at: suspendedAt
            }
        );

        if (!rpcError && rpcData) {
            return rpcData;
        }

        if (isLastAdminLockoutError(rpcError)) {
            throw new AppError(
                409,
                "LAST_ADMIN_LOCKOUT",
                "Cannot suspend the last active administrator account"
            );
        }

        if (rpcError && !isMissingRpcError(rpcError)) {
            throw new AppError(
                500,
                "PROFILE_SUSPEND_FAILED",
                "Location sharing was stopped, but updating suspension status failed. Retry suspension to complete.",
                { retryable: true, locationCleanupCompleted: true }
            );
        }
    }

    const { data: updatedProfile, error: profileUpdateError } = await dbClient
        .from("profiles")
        .update({
            status: "suspended",
            suspended_at: suspendedAt
        })
        .eq("id", targetUserId)
        .select("id, status, suspended_at")
        .single();

    if (profileUpdateError) {
        if (isLastAdminLockoutError(profileUpdateError)) {
            throw new AppError(
                409,
                "LAST_ADMIN_LOCKOUT",
                "Cannot suspend the last active administrator account"
            );
        }
    }

    if (profileUpdateError || !updatedProfile) {
        throw new AppError(
            500,
            "PROFILE_SUSPEND_FAILED",
            "Location sharing was stopped, but updating suspension status failed. Retry suspension to complete.",
            { retryable: true, locationCleanupCompleted: true }
        );
    }

    return updatedProfile;
};

const suspendAccount = async (userId, deps = {}) => {
    const dbClient = deps.dbClient ?? supabase;
    const stopLocationSharing = deps.stopLocationSharing ?? stopUserLocationSharing;

    const { userId: targetUserId, profile } = await getTargetAccountOrThrow(
        userId,
        dbClient
    );

    await assertNotLastActiveAdmin(dbClient, targetUserId, profile);

    const locationCleanup = deps.requestId
        ? await stopLocationSharing(targetUserId, "ACCOUNT_SUSPENSION", { requestId: deps.requestId })
        : await stopLocationSharing(targetUserId, "ACCOUNT_SUSPENSION");

    const suspendedAt =
        profile.status === "suspended" && profile.suspended_at
            ? profile.suspended_at
            : new Date().toISOString();

    const updatedProfile = await suspendProfileRecord(
        dbClient,
        targetUserId,
        profile,
        suspendedAt
    );

    const { error: banError } = await dbClient.auth.admin.updateUserById(
        targetUserId,
        { ban_duration: PERMANENT_SUSPENSION_BAN_DURATION }
    );

    if (banError) {
        const { error: rollbackError } = await dbClient
            .from("profiles")
            .update({
                status: profile.status,
                suspended_at: profile.suspended_at ?? null
            })
            .eq("id", targetUserId);

        if (rollbackError) {
            throw new AppError(
                500,
                "SUSPEND_PARTIAL_FAILURE",
                "Account suspension partially failed during Auth ban and rollback failed. Retry suspension to reconcile state.",
                { retryable: true, rolledBack: false }
            );
        }

        throw new AppError(
            502,
            "AUTH_BAN_FAILED",
            "Failed to apply authentication ban; profile status was rolled back. Retry suspension.",
            { retryable: true, rolledBack: true }
        );
    }

    return {
        userId: targetUserId,
        status: updatedProfile.status,
        suspendedAt: updatedProfile.suspended_at,
        authBanned: true,
        locationCleanup
    };
};

const reactivateAccount = async (userId, deps = {}) => {
    const dbClient = deps.dbClient ?? supabase;

    const { userId: targetUserId, profile, authUser } = await getTargetAccountOrThrow(
        userId,
        dbClient
    );

    const { error: unbanError } = await dbClient.auth.admin.updateUserById(
        targetUserId,
        { ban_duration: "none" }
    );

    if (unbanError) {
        throw new AppError(
            502,
            "AUTH_UNBAN_FAILED",
            "Failed to remove authentication ban. Retry reactivation.",
            { retryable: true }
        );
    }

    const { data: updatedProfile, error: profileUpdateError } = await dbClient
        .from("profiles")
        .update({
            status: "active",
            suspended_at: null
        })
        .eq("id", targetUserId)
        .select("id, status, suspended_at")
        .single();

    if (profileUpdateError || !updatedProfile) {
        const wasBanned =
            profile.status === "suspended" || Boolean(authUser.banned_until);

        if (wasBanned) {
            const { error: rollbackError } = await dbClient.auth.admin.updateUserById(
                targetUserId,
                { ban_duration: PERMANENT_SUSPENSION_BAN_DURATION }
            );

            if (rollbackError) {
                throw new AppError(
                    500,
                    "REACTIVATE_PARTIAL_FAILURE",
                    "Account reactivation partially failed and ban rollback failed. Retry reactivation to reconcile state.",
                    { retryable: true, rolledBack: false }
                );
            }
        }

        throw new AppError(
            500,
            "PROFILE_REACTIVATE_FAILED",
            "Failed to restore profile status; authentication ban was preserved. Retry reactivation.",
            { retryable: true, rolledBack: true }
        );
    }

    return {
        userId: targetUserId,
        status: updatedProfile.status,
        suspendedAt: updatedProfile.suspended_at,
        authBanned: false
    };
};

const getUserDetails = async (userId, deps = {}) => {
    const dbClient = deps.dbClient ?? supabase;

    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    const normalizedUserId = normalizeUuid(userId);

    const { data, error } = await dbClient
        .from("profiles")
        .select("id, username, full_name")
        .eq("id", normalizedUserId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    if (!data) {
        throw new AppError(404, "USER_NOT_FOUND", "User not found");
    }

    return {
        user_id: data.id,
        username: data.username ?? "",
        display_name: data.full_name ?? ""
    };
};

const checkUserStatus = async (userId, deps = {}) => {
    const dbClient = deps.dbClient ?? supabase;

    if (!isValidUuid(userId)) {
        throw new AppError(400, "INVALID_USER_ID", "Invalid user ID");
    }

    const normalizedUserId = normalizeUuid(userId);

    const { data, error } = await dbClient
        .from("profiles")
        .select("id, status")
        .eq("id", normalizedUserId)
        .maybeSingle();

    if (error) {
        throw error;
    }

    if (!data) {
        return {
            exists: false,
            active: false
        };
    }

    return {
        exists: true,
        active: data.status === "active"
    };
};

export {
    registerUser,
    loginUser,
    getUserProfile,
    updateProfile,
    logoutUser,
    refreshUserSession,
    verifyCurrentPassword,
    changePassword,
    sendPasswordResetEmail,
    resetUserPassword,
    getUsersByIds,
    deleteAccount,
    suspendAccount,
    reactivateAccount,
    getUserDetails,
    checkUserStatus,
    extractJwtAmrMethods,
    getPasswordResetRedirectUrl
};