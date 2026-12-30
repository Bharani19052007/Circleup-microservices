import { randomUUID } from "node:crypto";

const UUID_HEADER_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default function requestId(req, res, next) {
    const incoming = req.headers["x-request-id"];
    const id = typeof incoming === "string" && UUID_HEADER_REGEX.test(incoming.trim())
        ? incoming.trim().toLowerCase()
        : randomUUID();
    req.requestId = id;
    res.setHeader("x-request-id", id);

    const startedAt = Date.now();
    res.on("finish", () => {
        const cleanPath = String(req.originalUrl || req.path || "").split("?")[0];
        console.log(JSON.stringify({
            timestamp: new Date().toISOString(),
            level: "info",
            service: "expense-service",
            requestId: id,
            method: req.method,
            path: cleanPath,
            statusCode: res.statusCode,
            responseTimeMs: Date.now() - startedAt
        }));
    });
    next();
}
