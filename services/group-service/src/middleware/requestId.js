const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

const requestId = (req, res, next) => {
    const id = req.headers["x-request-id"];

    req.requestId = typeof id === "string" && SAFE_REQUEST_ID.test(id)
        ? id
        : "missing-request-id";

    res.setHeader("X-Request-Id", req.requestId);

    const startTime = Date.now();

    res.on("finish", () => {
        // Log path only (never req.originalUrl) so query parameters/tokens are not recorded.
        const log = {
            timestamp: new Date().toISOString(),
            level: "info",
            service: "group-service",
            requestId: req.requestId,
            method: req.method,
            path: req.path,
            statusCode: res.statusCode,
            responseTime: `${Date.now() - startTime}ms`
        };

        console.log(JSON.stringify(log));
    });

    next();
};

export default requestId;