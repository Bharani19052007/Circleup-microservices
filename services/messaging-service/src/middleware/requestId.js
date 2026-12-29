import { randomUUID } from "node:crypto";

const SAFE_REQUEST_ID_REGEX = /^[A-Za-z0-9._-]{1,64}$/;

const resolveRequestId = (incoming) => {
    if (typeof incoming !== "string") {
        return randomUUID();
    }
    const trimmed = incoming.trim();
    return SAFE_REQUEST_ID_REGEX.test(trimmed) ? trimmed : randomUUID();
};

const requestId = (req, res, next) => {
    const id = resolveRequestId(req.headers["x-request-id"]);

    req.requestId = id;
    res.setHeader("X-Request-Id", id);

    const startTime = Date.now();
    res.on("finish", () => {
        console.log(JSON.stringify({
            timestamp: new Date().toISOString(),
            level: "info",
            service: "messaging-service",
            requestId: req.requestId,
            method: req.method,
            path: req.path,
            statusCode: res.statusCode,
            responseTimeMs: Date.now() - startTime
        }));
    });

    next();
};

export default requestId;
