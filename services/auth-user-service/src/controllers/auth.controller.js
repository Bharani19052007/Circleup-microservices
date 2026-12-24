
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
import { AppError } from "../utils/errors.js";

const register = async (req, res) => {
    try {
        const { email, password } = req.body;
        const data = await registerUser(email, password);
        return res.status(201).json({
            success: true,
            message: "User registered successfully",
            data
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
const login = async (req, res) => {
    try {
        const { email, password } = req.body;
        const data = await loginUser(email, password);
        return res.status(200).json({
            success: true,
            message: "Logged in successfully",
            data
        });
    } catch (error) {
        if (error instanceof AppError) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
const getUserProfileController = async (req, res) => {
    try {
        const userId = req.user.id;
        const data = await getUserProfile(userId);
        return res.status(200).json({
            success: true,
            message: "User profile fetched successfully",
            data
        });
    } catch (error) {
    console.error("Get Profile Error:", error);
    return res.status(500).json({
        success: false,
        message: "Internal server error"
    });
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
        const userId = req.user.id;
        const profileData = req.body;
        const data = await updateProfile(userId, profileData);
        return res.status(200).json({
            success: true,
            message: "User profile updated successfully",
            data
        });
    } catch(error) {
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
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
const refreshTokenController = async (req, res) => {
    try {
        const refreshToken = req.body.refresh_token;
        if (!refreshToken) {
            return res.status(400).json({
                success: false,
                message: "Refresh token is required"
            });
        }
        const data = await refreshUserSession(refreshToken);
        return res.status(200).json({
            success: true,
            message: "Token refreshed successfully",
            data
        });
    } catch (error) {
        if (error instanceof AppError) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }
        if (error.code === "validation_failed") {
            return res.status(401).json({
                success: false,
                message: "Invalid refresh token"
            });
        }
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
const changePasswordController = async (req, res) => {
    try {
        const { current_password, new_password } = req.body;
        const userEmail = req.user.email;
        if (!current_password || !new_password) {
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
        if (error.code === "invalid_credentials") {
            return res.status(401).json({
                success: false,
                message: "Current password is incorrect"
            });
        }
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
const forgotPasswordController = async (req, res) => {
    try {
        const { email } = req.body;
        if (!email) {
            return res.status(400).json({
                success: false,
                message: "Email is required"
            });
        }
        await sendPasswordResetEmail(email);
        return res.status(200).json({
            success: true,
            message: "If the account exists, a password reset email will be sent."
        });
    } catch (error) {
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
const resetPasswordController = async (req, res) => {
    try {
        const {
            access_token,
            refresh_token,
            new_password
        } = req.body;
        if (!access_token || !refresh_token || !new_password) {
            return res.status(400).json({
                success: false,
                message: "Access token, refresh token and new password are required"
            });
        }
        if (typeof new_password !== "string" || new_password.length < 8) {
            return res.status(400).json({
                success: false,
                message: "Password must be at least 8 characters"
            });
        }
        await resetUserPassword(
            access_token,
            refresh_token,
            new_password
        );
        return res.status(200).json({
            success: true,
            message: "Password reset successfully"
        });
    } catch (error) {
        if (error.status === 400 || error.status === 401) {
            return res.status(error.status).json({
                success: false,
                message: "Invalid or expired recovery session, or password does not meet requirements"
            });
        }
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};
const deleteAccountController = async (req, res) => {
    try {
        const userId = req.targetUserId;
        const result = await deleteAccount(userId);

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
        const result = await suspendAccount(userId);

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
    reactivateAccountController
};
