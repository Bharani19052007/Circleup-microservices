import { getSupabaseAuthClient } from "../config/supabaseAuth.js";
import * as defaultAuthClient from "../grpc/auth.client.js";
import { AppError, isValidUuid, normalizeUuid } from "../utils/errors.js";

const BEARER_HEADER_REGEX = /^Bearer[ \t]+([^\s,]+)$/i;

/**
 * Extract bearer token from an Authorization header or raw token string.
 */
export function extractAuthToken(raw) {
    if (typeof raw !== "string") {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    const match = BEARER_HEADER_REGEX.exec(trimmed);
    if (match) {
        return match[1];
    }
    if (/\s/.test(trimmed)) {
        return null;
    }
    return trimmed;
}

/**
 * Decode JWT exp claim in milliseconds purely for local timer scheduling on an already verified JWT.
 */
export function decodeJwtExpiryMs(token) {
    if (typeof token !== "string") {
        return null;
    }
    const parts = token.split(".");
    if (parts.length !== 3) {
        return null;
    }
    try {
        const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
        if (typeof payload?.exp === "number" && Number.isFinite(payload.exp)) {
            return payload.exp * 1000;
        }
    } catch {
        return null;
    }
    return null;
}

/**
 * Shared token + AuthService.CheckUserStatus verifier used by both REST and Socket.IO.
 */
export async function verifyUserTokenAndStatus(token, deps = {}) {
    const verifyToken = deps.verifyToken ?? ((jwt) => getSupabaseAuthClient().auth.getUser(jwt));
    const checkUserStatus = deps.checkUserStatus ?? defaultAuthClient.checkUserStatus;
    const accountRevocation = deps.accountRevocation ?? null;
    const requestId = deps.requestId;

    if (!token || typeof token !== "string") {
        throw new AppError(401, "TOKEN_REQUIRED", "Access token is required");
    }

    let result;
    try {
        result = await verifyToken(token);
    } catch {
        throw new AppError(401, "INVALID_TOKEN", "Invalid or expired access token");
    }

    const user = result?.data?.user;
    if (result?.error || !user?.id || !isValidUuid(user.id)) {
        throw new AppError(401, "INVALID_TOKEN", "Invalid or expired access token");
    }

    const normalizedUserId = normalizeUuid(user.id);

    let status;
    try {
        status = await checkUserStatus(normalizedUserId, { requestId });
    } catch (error) {
        if (error instanceof AppError) {
            if (error.statusCode === 503 || error.statusCode === 504) {
                throw new AppError(error.statusCode, error.code || "AUTH_UNAVAILABLE", error.message);
            }
            if (error.statusCode === 401) {
                throw new AppError(401, "AUTH_UNVERIFIED", "Authentication could not be verified");
            }
        }
        throw new AppError(502, "AUTH_CHECK_FAILED", "Unable to verify user status");
    }

    if (!status?.exists || !status?.active) {
        throw new AppError(403, "ACCOUNT_INACTIVE", "User account is inactive or suspended");
    }

    if (accountRevocation) {
        let revoked = false;
        try {
            revoked = await accountRevocation.isUserRevoked(normalizedUserId);
        } catch {
            throw new AppError(503, "REVOCATION_CHECK_UNAVAILABLE", "Account verification temporarily unavailable");
        }
        if (revoked) {
            throw new AppError(403, "ACCOUNT_INACTIVE", "User account is inactive or suspended");
        }
    }

    return {
        user: {
            id: normalizedUserId,
            email: user.email ?? null
        },
        token
    };
}

/**
 * Create Bearer JWT authentication middleware backed by Supabase Auth + AuthService.CheckUserStatus gRPC.
 */
export function createAuthenticateUser(deps = {}) {
    return async (req, res, next) => {
        try {
            const header = req.headers?.authorization;
            const match = typeof header === "string" ? BEARER_HEADER_REGEX.exec(header.trim()) : null;

            if (!match) {
                return res.status(401).json({
                    success: false,
                    message: "Access token is required"
                });
            }

            const verified = await verifyUserTokenAndStatus(match[1], {
                verifyToken: deps.verifyToken,
                checkUserStatus: deps.checkUserStatus,
                accountRevocation: deps.accountRevocation,
                requestId: req.requestId
            });

            req.user = verified.user;
            req.token = verified.token;
            return next();
        } catch (error) {
            if (error instanceof AppError) {
                return res.status(error.statusCode).json({
                    success: false,
                    message: error.message
                });
            }
            console.error("Messaging authentication error:", error?.code || error?.name || "AUTH_ERROR");
            return res.status(401).json({
                success: false,
                message: "Invalid or expired access token"
            });
        }
    };
}

export const authenticateUser = createAuthenticateUser();
export default authenticateUser;
