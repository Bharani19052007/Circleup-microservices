import { isValidUuid } from "../utils/errors.js";

const authorizeAdmin = (req, res, next) => {
    if (!req.user || !req.user.id) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized"
        });
    }

    if (req.user.role !== "admin") {
        return res.status(403).json({
            success: false,
            message: "Administrator access required"
        });
    }

    const targetUserId = req.params.userId;
    if (!isValidUuid(targetUserId)) {
        return res.status(400).json({
            success: false,
            message: "Invalid target user ID"
        });
    }

    req.targetUserId = targetUserId.trim();
    next();
};

export default authorizeAdmin;
