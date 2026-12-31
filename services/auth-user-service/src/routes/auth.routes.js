import { Router } from "express";
import {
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
} from "../controllers/auth.controller.js";
import authenticateUser from "../middleware/auth.middleware.js";
import authorizeAccountAction from "../middleware/authorizeAccountAction.js";
import authorizeAdmin from "../middleware/authorizeAdmin.js";
import { createRateLimiter } from "../middleware/rateLimit.js";

/**
 * Create Auth REST router with endpoint rate limiting.
 */
export function createAuthRouter(deps = {}) {
    const router = Router();
    const authStrictLimit = deps.rateLimiters?.authStrict ?? createRateLimiter({
        windowMs: 15 * 60 * 1000,
        max: Number(process.env.AUTH_RATE_LIMIT_MAX || 20),
        message: "Too many authentication attempts, please try again later"
    });
    const sessionLimit = deps.rateLimiters?.session ?? createRateLimiter({
        windowMs: 15 * 60 * 1000,
        max: Number(process.env.AUTH_SESSION_RATE_LIMIT_MAX || 30),
        message: "Too many token or password requests, please try again later"
    });
    const generalLimit = deps.rateLimiters?.general ?? createRateLimiter({
        windowMs: 60 * 1000,
        max: Number(process.env.AUTH_GENERAL_RATE_LIMIT_MAX || 120),
        message: "Too many requests, please try again later"
    });

    router.get("/test", (req, res) => {
        res.status(200).json({
            message: "Auth service is working"
        });
    });

    router.get("/oauth/config", generalLimit, deps.getOAuthConfig ?? getOAuthConfigController);
    router.post("/oauth/complete", sessionLimit, deps.completeOAuth ?? completeOAuthController);
    router.post("/register", authStrictLimit, register);
    router.post("/login", authStrictLimit, login);
    router.post("/forgot-password", authStrictLimit, forgotPasswordController);
    router.post("/reset-password", authStrictLimit, resetPasswordController);
    router.post("/refresh", sessionLimit, refreshTokenController);
    router.post("/change-password", sessionLimit, authenticateUser, changePasswordController);

    router.get("/me", generalLimit, authenticateUser, getUserProfileController);
    router.patch("/me", generalLimit, authenticateUser, updateProfileController);
    router.post("/logout", generalLimit, authenticateUser, logout);

    router.delete(
        "/account",
        generalLimit,
        authenticateUser,
        authorizeAccountAction,
        deleteAccountController
    );
    router.delete(
        "/account/:userId",
        generalLimit,
        authenticateUser,
        authorizeAccountAction,
        deleteAccountController
    );
    router.patch(
        "/account/suspend",
        generalLimit,
        authenticateUser,
        authorizeAccountAction,
        suspendAccountController
    );
    router.patch(
        "/account/:userId/suspend",
        generalLimit,
        authenticateUser,
        authorizeAccountAction,
        suspendAccountController
    );
    router.patch(
        "/account/:userId/reactivate",
        generalLimit,
        authenticateUser,
        authorizeAdmin,
        reactivateAccountController
    );

    return router;
}

const router = createAuthRouter();
export default router;
