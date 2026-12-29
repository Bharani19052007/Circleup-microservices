import express from "express";
import cors from "cors";
import helmet from "helmet";
import authRouter, { createAuthRouter } from "./routes/auth.routes.js";
import requestId from "./middleware/requestId.js";
import { AppError } from "./utils/errors.js";

const parseAllowedOrigins = (env = process.env) => {
    const raw = (env.CORS_ORIGIN || env.FRONTEND_ORIGIN || "").trim();
    if (raw) {
        return raw.split(",").map((item) => item.trim()).filter(Boolean);
    }

    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    return isProd ? [] : ["http://localhost:5173"];
};

/**
 * Create Auth & User Service Express application with security headers, CORS allowlist, and JSON error sanitization.
 */
export function createApp(deps = {}) {
    const app = express();
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();

    app.use(helmet());
    app.use(requestId);
    app.use(cors({
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.includes(origin)) {
                return callback(null, true);
            }
            return callback(null, false);
        }
    }));
    app.use(express.json({ limit: "16kb" }));

    const router = deps.authRouter ?? (deps.rateLimiters ? createAuthRouter(deps) : authRouter);
    app.use("/api/auth", router);

    app.use((req, res) => {
        res.status(404).json({
            success: false,
            message: "Endpoint not found"
        });
    });

    app.use((err, req, res, _next) => {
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

        console.error("Unhandled Auth REST error:", err?.code || err?.name || "INTERNAL");
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    });

    return app;
}

const app = createApp();

export default app;
