export function errorHandler(err, req, res, next) {
    if (res.headersSent) {
        return next(err);
    }

    if (
        err?.type === "entity.parse.failed" ||
        (err instanceof SyntaxError && err?.status === 400 && "body" in err)
    ) {
        return res.status(400).json({
            success: false,
            message: "Invalid JSON payload"
        });
    }

    if (err?.type === "entity.too.large" || err?.status === 413) {
        return res.status(413).json({
            success: false,
            message: "Request body too large"
        });
    }

    if (
        err?.type === "charset.unsupported" ||
        err?.type === "encoding.unsupported" ||
        err?.status === 415
    ) {
        return res.status(415).json({
            success: false,
            message: "Unsupported request encoding"
        });
    }

    if (Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 500) {
        return res.status(err.statusCode).json({
            success: false,
            message: err.message || "Bad request"
        });
    }

    console.error("Unhandled REST error", {
        name: err?.name,
        code: err?.code,
        status: err?.status ?? err?.statusCode
    });
    return res.status(500).json({
        success: false,
        message: "Internal server error"
    });
}

export default errorHandler;
