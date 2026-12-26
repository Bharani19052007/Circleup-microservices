const requestId = (req, res, next) => {
    const id = req.headers["x-request-id"];

    req.requestId = id || "missing-request-id";

    res.setHeader("X-Request-Id", req.requestId);

    const startTime = Date.now();

    res.on("finish", () => {
        const log = {
            timestamp: new Date().toISOString(),
            level: "info",
            service: "auth-user-service",
            requestId: req.requestId,
            method: req.method,
            path: req.originalUrl,
            statusCode: res.statusCode,
            responseTime: `${Date.now() - startTime}ms`
        };

        console.log(JSON.stringify(log));
    });

    next();
};

export default requestId;