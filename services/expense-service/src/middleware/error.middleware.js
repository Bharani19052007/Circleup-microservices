import { AppError } from "../utils/errors.js";
import { isTransientDbError } from "../config/db.js";

export default function errorHandler(err, req, res, _next) {
    if (err?.type === "entity.parse.failed" || err instanceof SyntaxError) {
        return res.status(400).json({
            success: false,
            code: "INVALID_JSON",
            message: "Malformed JSON request body"
        });
    }
    if (err?.type === "entity.too.large") {
        return res.status(413).json({
            success: false,
            code: "PAYLOAD_TOO_LARGE",
            message: "Request body is too large"
        });
    }
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            success: false,
            code: err.code,
            message: err.message,
            ...(err.details ? { details: err.details } : {})
        });
    }
    if (err?.code === "23505") {
        return res.status(409).json({
            success: false,
            code: "CONFLICT",
            message: "Duplicate record conflict"
        });
    }
    if (err?.code === "23514") {
        return res.status(400).json({
            success: false,
            code: "INTEGRITY_VIOLATION",
            message: "Expense split integrity constraint violated"
        });
    }
    if (isTransientDbError(err)) {
        console.warn("Expense database unavailable:", err?.code || err?.name || "DB_ERROR");
        return res.status(503).json({
            success: false,
            code: "DATABASE_UNAVAILABLE",
            message: "Expense database is temporarily unavailable"
        });
    }
    console.error("Unhandled Expense error:", err?.code || err?.name || "INTERNAL");
    return res.status(500).json({
        success: false,
        code: "INTERNAL_ERROR",
        message: "Internal server error"
    });
}
