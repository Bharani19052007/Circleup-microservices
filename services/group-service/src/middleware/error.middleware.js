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

    if (Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
        return res.status(err.statusCode).json({
            success: false,
            message: err.message || "Bad request"
        });
    }

    console.error("Group Service Error:", err?.code || err?.name || "INTERNAL");
    return res.status(500).json({
        success: false,
        message: "Internal server error"
    });
}

export default errorHandler;
