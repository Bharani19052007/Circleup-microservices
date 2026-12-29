import { supabaseAuth } from "../config/supabase.js";
import * as authClient from "../grpc/authClient.js";
import { AppError, isValidUuid, normalizeUuid } from "../utils/grpcUtils.js";

const BEARER_HEADER_REGEX = /^Bearer[ \t]+([^\s,]+)$/i;

/**
 * Create Express middleware enforcing Supabase JWT verification and active account status.
 */
export function createAuthenticateUser(deps = {}) {
    const authProvider = deps.supabaseAuth ?? supabaseAuth;
    const verifyToken = deps.verifyToken ?? ((token) => authProvider.auth.getUser(token));
    const checkUserStatus = deps.checkUserStatus ?? authClient.checkUserStatus;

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

            const token = match[1];
            const result = await verifyToken(token);
            const user = result?.data?.user;

            if (result?.error || !user?.id || !isValidUuid(user.id)) {
                return res.status(401).json({
                    success: false,
                    message: "Invalid or expired access token"
                });
            }

            const normalizedUserId = normalizeUuid(user.id);

            let status;
            try {
                status = await checkUserStatus(normalizedUserId, {
                    requestId: req.requestId
                });
            } catch (error) {
                if (error instanceof AppError) {
                    if (error.statusCode === 503 || error.statusCode === 504) {
                        return res.status(error.statusCode).json({
                            success: false,
                            message: error.message
                        });
                    }
                    if (error.statusCode === 401) {
                        return res.status(401).json({
                            success: false,
                            message: "Authentication could not be verified"
                        });
                    }
                }

                return res.status(502).json({
                    success: false,
                    message: "Unable to verify user status"
                });
            }

            if (!status?.exists || !status?.active) {
                return res.status(403).json({
                    success: false,
                    message: "User account is inactive or suspended"
                });
            }

            req.user = {
                id: normalizedUserId,
                email: user.email ?? null
            };
            req.token = token;

            return next();
        } catch (error) {
            console.error("Media authentication error:", error?.code || error?.name || "AUTH_ERROR");
            return res.status(401).json({
                success: false,
                message: "Invalid or expired access token"
            });
        }
    };
}

export const authenticateUser = createAuthenticateUser();
export default authenticateUser;
