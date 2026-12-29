import express from "express";
import cors from "cors";
import helmet from "helmet";
import multer from "multer";

import defaultMediaRoutes, { createMediaRouter } from "./routes/mediaRoutes.js";
import requestId from "./middleware/requestId.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { AppError } from "./utils/grpcUtils.js";

const parseAllowedOrigins = (env = process.env) => {
    const raw = (env.CORS_ORIGIN || env.FRONTEND_ORIGIN || "").trim();
    if (raw) {
        return raw.split(",").map((item) => item.trim()).filter(Boolean);
    }

    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    return isProd ? [] : ["http://localhost:5173"];
};

/**
 * Create Media Express app with fail-closed CORS allowlist, rate limiting, and sanitized JSON error handling.
 */
export function createApp(deps = {}) {
    const app = express();
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();
    const mediaRateLimit = deps.rateLimit ?? createRateLimiter({
        windowMs: 60 * 1000,
        max: Number(process.env.MEDIA_RATE_LIMIT_MAX || 120),
        message: "Too many media requests, please try again later"
    });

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

    app.get("/health", (req, res) => {
        res.status(200).json({
            success: true,
            message: "CircleUp Media Service is running!"
        });
    });

    const mediaRouter = deps.mediaRouter ?? (
        deps.authenticateUser || deps.authorization || deps.controllers
            ? createMediaRouter(deps)
            : defaultMediaRoutes
    );

    app.use("/api/media", mediaRateLimit, mediaRouter);

    app.use((error, req, res, _next) => {
        if (error instanceof multer.MulterError) {
            const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
            return res.status(status).json({
                success: false,
                message: error.code === "LIMIT_FILE_SIZE" ? "Uploaded file exceeds size limit" : "Invalid file upload"
            });
        }

        if (error?.message === "Only image files are allowed!") {
            return res.status(400).json({
                success: false,
                message: error.message
            });
        }

        if (error?.type === "entity.parse.failed" || error instanceof SyntaxError) {
            return res.status(400).json({
                success: false,
                message: "Invalid JSON request body"
            });
        }

        if (error instanceof AppError) {
            return res.status(error.statusCode).json({
                success: false,
                message: error.message
            });
        }

        console.error("Unhandled Media REST error:", error?.code || error?.name || "INTERNAL");
        return res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    });

    return app;
}

const app = createApp();

export default app;
