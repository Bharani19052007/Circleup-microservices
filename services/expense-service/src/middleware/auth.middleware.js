import { getSupabaseAuthClient } from "../config/supabaseAuth.js";
import { checkUserStatus as defaultCheckUserStatus } from "../grpc/auth.client.js";
import { isValidUuid, normalizeUuid } from "../utils/errors.js";

export function createAuthMiddleware({
    supabaseClient = null,
    checkUserStatus = defaultCheckUserStatus
} = {}) {
    return async (req, res, next) => {
        const header = req.headers.authorization;
        if (typeof header !== "string" || !header.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                code: "UNAUTHORIZED",
                message: "Authorization Bearer token required"
            });
        }
        const token = header.slice(7).trim();
        if (!token) {
            return res.status(401).json({
                success: false,
                code: "UNAUTHORIZED",
                message: "Authorization Bearer token required"
            });
        }

        const sb = supabaseClient ?? getSupabaseAuthClient();
        if (!sb) {
            return res.status(503).json({
                success: false,
                code: "AUTH_UNAVAILABLE",
                message: "Authentication service is not configured"
            });
        }

        try {
            const { data, error } = await sb.auth.getUser(token);
            if (error || !data?.user || !isValidUuid(data.user.id)) {
                if (error?.code === "user_banned") {
                    return res.status(403).json({
                        success: false,
                        code: "ACCOUNT_INACTIVE",
                        message: "Account is suspended"
                    });
                }
                return res.status(401).json({
                    success: false,
                    code: "INVALID_TOKEN",
                    message: "Invalid or expired authentication token"
                });
            }

            const userId = normalizeUuid(data.user.id);
            const status = await checkUserStatus(userId, { requestId: req.requestId });
            if (!status?.exists || !status?.active) {
                return res.status(403).json({
                    success: false,
                    code: "ACCOUNT_INACTIVE",
                    message: "Account is suspended or inactive"
                });
            }

            req.user = { id: userId, email: data.user.email || null };
            req.token = token;
            next();
        } catch (err) {
            if (err?.statusCode === 503 || err?.code === "AUTH_UNAVAILABLE" || err?.code === "UNAVAILABLE") {
                return res.status(503).json({
                    success: false,
                    code: "AUTH_UNAVAILABLE",
                    message: "Authentication verification temporarily unavailable"
                });
            }
            return res.status(401).json({
                success: false,
                code: "INVALID_TOKEN",
                message: "Invalid or expired authentication token"
            });
        }
    };
}
