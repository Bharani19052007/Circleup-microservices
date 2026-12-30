import { randomUUID } from "node:crypto";

const SAFE_REQ_ID_RE = /^[a-zA-Z0-9._:-]{1,64}$/;

export default function requestId(req, res, next) {
    const incoming = typeof req.headers["x-request-id"] === "string" ? req.headers["x-request-id"].trim() : "";
    req.requestId = SAFE_REQ_ID_RE.test(incoming) ? incoming : randomUUID();
    res.setHeader("x-request-id", req.requestId);
    const start = Date.now();
    res.on("finish", () => {
        console.log(JSON.stringify({
            timestamp: new Date().toISOString(),
            level: "info",
            service: "payment-service",
            requestId: req.requestId,
            method: req.method,
            path: req.path,
            statusCode: res.statusCode,
            responseTimeMs: Date.now() - start
        }));
    });
    next();
}
