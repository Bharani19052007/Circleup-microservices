import { isValidUuid, normalizeUuid } from "../utils/errors.js";

const authorizeAccountAction = (req, res, next) => {
    if (!req.user || !req.user.id || !isValidUuid(req.user.id)) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized"
        });
    }

    const targetUserId = req.params.userId ?? req.user.id;

    if (!isValidUuid(targetUserId)) {
        return res.status(400).json({
            success: false,
            message: "Invalid target user ID"
        });
    }

    if (!["user", "admin"].includes(req.user.role)) {
        return res.status(403).json({
            success: false,
            message: "Account action not permitted"
        });
    }

    const normalizedTargetId = normalizeUuid(targetUserId);
    const isAdmin = req.user.role === "admin";
    const isAccountOwner = normalizeUuid(req.user.id) === normalizedTargetId;

    if (!isAdmin && !isAccountOwner) {
        return res.status(403).json({
            success: false,
            message: "You are not authorized to perform this action"
        });
    }

    req.targetUserId = normalizedTargetId;
    next();
};

export default authorizeAccountAction;
