import { AppError } from "../utils/errors.js";
import { isTransientDbError } from "../config/db.js";

export default function errorHandler(err, req, res, _next) {
    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
        return res.status(400).json({
            success: false,
            code: "INVALID_JSON",
            message: "Malformed JSON request body"
        });
    }
    if (err instanceof AppError) {
        return res.status(err.statusCode).json({
            success: false,
            code: err.code,
            message: err.message
        });
    }
    if (isTransientDbError(err)) {
        return res.status(503).json({
            success: false,
            code: "DATABASE_UNAVAILABLE",
            message: "Payment database temporarily unavailable"
        });
    }
    console.error("Payment service error:", err?.code || err?.name || "INTERNAL_ERROR");
    return res.status(500).json({
        success: false,
        code: "INTERNAL_ERROR",
        message: "Internal server error"
    });
}
