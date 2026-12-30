import { AppError } from "../utils/errors.js";
import { classifyDbError, isDbUnavailableError } from "../config/db.js";

export function errorHandler(err, req, res, next) {
    if (res.headersSent) {
        return next(err);
    }

    if (err?.type === "entity.too.large") {
        return res.status(413).json({
            success: false,
            message: "Request payload too large"
        });
    }

    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
        return res.status(400).json({
            success: false,
            message: "Invalid JSON request body"
        });
    }

    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            success: false,
            code: err.code,
            message: err.message
        });
    }

    if (isDbUnavailableError(err)) {
        console.error("Messaging database unavailable:", classifyDbError(err));
        return res.status(503).json({
            success: false,
            code: "DATABASE_UNAVAILABLE",
            message: "Database temporarily unavailable"
        });
    }

    console.error("Unhandled Messaging error:", err?.code || err?.name || "INTERNAL");
    return res.status(500).json({
        success: false,
        message: "Internal server error"
    });
}

export default errorHandler;
