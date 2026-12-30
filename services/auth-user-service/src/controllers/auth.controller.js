
import {
    registerUser,
    loginUser,
    getUserProfile,
    updateProfile,
    logoutUser,
    refreshUserSession,
    changePassword,
    sendPasswordResetEmail,
    resetUserPassword,
    deleteAccount,
    suspendAccount,
    reactivateAccount
} from "../services/auth.service.js";
import {
    getOAuthPublicConfig,
    completeGoogleOAuthLogin,
    extractAuthProviders
} from "../services/oauth.service.js";
import { AppError } from "../utils/errors.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 128;

const isPlainObject = (value) =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);

const normalizeEmailInput = (rawEmail) => {
    if (typeof rawEmail !== "string") {
        return null;
    }
    const normalized = rawEmail.trim().toLowerCase();
    if (!normalized || normalized.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(normalized)) {
        return null;
    }
    return normalized;
};

const isValidPasswordString = (value, minLength = 1) =>
    typeof value === "string" && value.length >= minLength && value.length <= MAX_PASSWORD_LENGTH;

const mapGoTrueError = (res, error, fallbackMessage) => {
    if (error instanceof AppError) {
        return res.status(error.statusCode).json({
            success: false,
            code: error.code,
            message: error.message
        });
    }

    const code = error?.code;
    if (code === "invalid_credentials" || code === "validation_failed") {
        return res.status(401).json({
            success: false,
            message: "Invalid credentials"
        });
    }
    if (code === "email_not_confirmed") {
        return res.status(403).json({
            success: false,
            message: "Email address is not confirmed"
        });
    }
    if (code === "email_exists" || code === "user_already_exists") {
        return res.status(409).json({
            success: false,
            message: "An account with this email already exists"
        });
    }
    if (code === "weak_password" || code === "same_password" || error?.status === 422 || error?.status === 400) {
        return res.status(error?.status === 422 ? 422 : 400).json({
            success: false,
            message: fallbackMessage
        });
    }
    if (error?.status === 401) {
        return res.status(401).json({
            success: false,
            message: "Invalid or expired authentication token"
        });
    }

    console.error("Auth controller error:", code || error?.name || "INTERNAL");
    return res.status(500).json({
        success: false,
        message: "Internal server error"
    });
};

const register = async (req, res) => {
    try {
        if (!isPlainObject(req.body)) {
            return res.status(400).json({
                success: false,
                message: "Request body is required"
            });
        }
        const email = normalizeEmailInput(req.body.email);
        const { password } = req.body;
        if (!email || !isValidPasswordString(password, 8)) {
            return res.status(400).json({
                success: false,
                message: "Valid email and password (8-128 characters) are required"
            });
        }
        const data = await registerUser(email, password);
        return res.status(201).json({
            success: true,
            message: "User registered successfully",
            data
        });
    } catch (error) {
        return mapGoTrueError(res, error, "Registration failed due to invalid input");
    }
};
const login = async (req, res) => {
    try {
        if (!isPlainObject(req.body)) {
            return res.status(400).json({
                success: false,
                message: "Request body is required"
            });
        }
        const email = normalizeEmailInput(req.body.email);
        const { password } = req.body;
        if (!email || !isValidPasswordString(password, 1)) {
            return res.status(400).json({
                success: false,
                message: "Valid email and password are required"
            });
        }
        const data = await loginUser(email, password);
        return res.status(200).json({
            success: true,
            message: "Logged in successfully",
            data
        });
    } catch (error) {
        return mapGoTrueError(res, error, "Invalid email or password");
    }
};
const getUserProfileController = async (req, res) => {
    try {
        const userId = req.user.id;
        const data = await getUserProfile(userId);
        const authProviders = extractAuthProviders(req.user);
        return res.status(200).json({
            success: true,
            message: "User profile fetched successfully",
            data: {
                ...data,
                auth_providers: authProviders,
                has_password: authProviders.includes("email")
            }
        });
    } catch (error) {
        return handleAccountActionError(res, "Get Profile Error", error, "Internal server error");
    }
};
const handleAccountActionError = (res, label, error, fallbackMessage) => {
    console.error(`${label}:`, error?.code || error?.message);

    if (error instanceof AppError) {
        return res.status(error.statusCode).json({
            success: false,
            code: error.code,
            message: error.message,
            ...(error.details ? { details: error.details } : {})
        });
    }

    return res.status(500).json({
        success: false,
        message: fallbackMessage
    });
};

const updateProfileController = async (req, res) => {
    try {
        if (!isPlainObject(req.body)) {
            return res.status(400).json({
                success: false,
                message: "Request body is required"
            });
        }
        const userId = req.user.id;
        const profileData = req.body;
        const data = await updateProfile(userId, profileData);
        return res.status(200).json({
            success: true,
            message: "User profile updated successfully",
            data
        });
    } catch (error) {
        return handleAccountActionError(res, "Update Profile Error", error, "Internal server error");
    }
};
const logout = async (req, res) => {
    try {
        const token = req.token;
        await logoutUser(token);
        return res.status(200).json({
            success: true,
            message: "User logged out successfully"
        });
    } catch (error) {
        return mapGoTrueError(res, error, "Logout failed");
    }
};
const refreshTokenController = async (req, res) => {
    try {
        if (!isPlainObject(req.body)) {
            return res.status(400).json({
                success: false,
                message: "Request body is required"
            });
        }
        const refreshToken = req.body.refresh_token;
        if (typeof refreshToken !== "string" || !refreshToken.trim()) {
            return res.status(400).json({
                success: false,
                message: "Refresh token is required"
            });
        }
        const data = await refreshUserSession(refreshToken.trim());
        return res.status(200).json({
            success: true,
            message: "Token refreshed successfully",
            data
        });
    } catch (error) {
        return mapGoTrueError(res, error, "Invalid refresh token");
    }
};
const changePasswordController = async (req, res) => {
    try {
        if (!isPlainObject(req.body)) {
            return res.status(400).json({
                success: false,
                message: "Request body is required"
            });
        }
        const { current_password, new_password } = req.body;
        const userEmail = req.user.email;
        const authProviders = extractAuthProviders(req.user);
        if (authProviders.length > 0 && !authProviders.includes("email")) {
            return res.status(400).json({
                success: false,
                code: "PASSWORD_LOGIN_NOT_ENABLED",
                message: "Password changes are not available for Google-only accounts. Manage your password in your Google Account."
            });
        }
        if (typeof current_password !== "string" || !current_password || !isValidPasswordString(new_password, 1)) {
            return res.status(400).json({
                success: false,
                message: "Current password and new password are required"
            });
        }
        if (new_password.length < 8) {
            return res.status(400).json({
                success: false,
                message: "New password must be at least 8 characters"
            });
        }
        if (new_password === current_password) {
            return res.status(400).json({
                success: false,
                message: "New password cannot be the same as current password"
            });
        }
        await changePassword(userEmail, current_password, new_password);
        return res.status(200).json({
            success: true,
            message: "Password changed successfully"
        });
    } catch (error) {
        if (error?.code === "invalid_credentials") {
            return res.status(401).json({
                success: false,
                message: "Current password is incorrect"
            });
        }
        return mapGoTrueError(res, error, "Password does not meet security requirements");
    }
};
const forgotPasswordController = async (req, res) => {
    try {
        if (!isPlainObject(req.body)) {
            return res.status(400).json({
                success: false,
                message: "Request body is required"
            });
        }
        const email = normalizeEmailInput(req.body.email);
        if (!email) {
            return res.status(400).json({
                success: false,
                message: "Valid email is required"
            });
        }
        await sendPasswordResetEmail(email);
        return res.status(200).json({
            success: true,
            message: "If the account exists, a password reset email will be sent."
        });
    } catch (error) {
        return mapGoTrueError(res, error, "Unable to process password reset request");
    }
};
const resetPasswordController = async (req, res) => {
    try {
        if (!isPlainObject(req.body)) {
            return res.status(400).json({
                success: false,
                message: "Request body is required"
            });
        }
        const {
            access_token,
            refresh_token,
            new_password
        } = req.body;
        if (
            typeof access_token !== "string" || !access_token.trim() ||
            typeof refresh_token !== "string" || !refresh_token.trim() ||
            !isValidPasswordString(new_password, 1)
        ) {
            return res.status(400).json({
                success: false,
                message: "Access token, refresh token and new password are required"
            });
        }
        if (new_password.length < 8) {
            return res.status(400).json({
                success: false,
                message: "Password must be at least 8 characters"
            });
        }
        await resetUserPassword(
            access_token.trim(),
            refresh_token.trim(),
            new_password
        );
        return res.status(200).json({
            success: true,
            message: "Password reset successfully"
        });
    } catch (error) {
        return mapGoTrueError(
            res,
            error,
            "Invalid or expired recovery session, or password does not meet requirements"
        );
    }
};
const deleteAccountController = async (req, res) => {
    try {
        const userId = req.targetUserId;
        const result = await deleteAccount(userId, { requestId: req.requestId });

        return res.status(200).json({
            success: true,
            message: "Account deleted successfully",
            data: result
        });
    } catch (error) {
        return handleAccountActionError(res, "Account Deletion Error", error, "Account deletion failed");
    }
};

const suspendAccountController = async (req, res) => {
    try {
        const userId = req.targetUserId;
        const result = await suspendAccount(userId, { requestId: req.requestId });

        return res.status(200).json({
            success: true,
            message: "Account suspended successfully",
            data: result
        });
    } catch (error) {
        return handleAccountActionError(res, "Account Suspension Error", error, "Account suspension failed");
    }
};

const reactivateAccountController = async (req, res) => {
    try {
        const userId = req.targetUserId;
        const result = await reactivateAccount(userId);

        return res.status(200).json({
            success: true,
            message: "Account reactivated successfully",
            data: result
        });
    } catch (error) {
        return handleAccountActionError(res, "Account Reactivation Error", error, "Account reactivation failed");
    }
};

const getOAuthConfigController = async (req, res) => {
    try {
        const redirectTo = typeof req.query?.redirect_to === "string" ? req.query.redirect_to : undefined;
        const data = await getOAuthPublicConfig({ redirectTo });
        return res.status(200).json({
            success: true,
            data
        });
    } catch (error) {
        return handleAccountActionError(res, "OAuth Config Error", error, "Unable to load OAuth configuration");
    }
};

const completeOAuthController = async (req, res) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Invalid Authorization Token"
            });
        }
        const token = authHeader.slice(7).trim();
        const data = await completeGoogleOAuthLogin(token);
        return res.status(200).json({
            success: true,
            message: data.is_new_user ? "Google account provisioned" : "Signed in with Google",
            data
        });
    } catch (error) {
        return handleAccountActionError(res, "OAuth Complete Error", error, "Google authentication failed");
    }
};

export {
    register,
    login,
    getUserProfileController,
    updateProfileController,
    logout,
    refreshTokenController,
    changePasswordController,
    forgotPasswordController,
    resetPasswordController,
    deleteAccountController,
    suspendAccountController,
    reactivateAccountController,
    getOAuthConfigController,
    completeOAuthController
};
