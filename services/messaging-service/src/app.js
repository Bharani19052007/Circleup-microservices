import express from "express";
import cors from "cors";
import helmet from "helmet";

import requestId from "./middleware/requestId.js";
import errorHandler from "./middleware/error.middleware.js";
import { createMessagingRouter } from "./routes/messaging.routes.js";
import { createRateLimiter } from "./middleware/rateLimit.js";

export const parseAllowedOrigins = (env = process.env) => {
    const raw = (env.CORS_ORIGIN || env.FRONTEND_ORIGIN || "").trim();
    if (raw) {
        return raw.split(",").map((item) => item.trim()).filter(Boolean);
    }

    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    return isProd ? [] : ["http://localhost:5173"];
};

/**
 * Create Messaging Express application with security headers, fail-closed CORS, rate limiting, and sanitized errors.
 */
export function createApp(deps = {}) {
    const app = express();
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();
    const globalLimit = deps.globalLimit ?? createRateLimiter({
        windowMs: 60 * 1000,
        max: Number(process.env.MESSAGING_GLOBAL_RATE_LIMIT_MAX || 300),
        message: "Too many requests, please try again later"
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
    app.use(express.json({ limit: "32kb" }));

    app.get("/health", (req, res) => {
        res.status(200).json({
            success: true,
            service: "messaging-service",
            status: "UP"
        });
    });

    const messagingRouter = deps.messagingRouter ?? createMessagingRouter(deps);
    app.use("/api/messaging", globalLimit, messagingRouter);

    app.use((req, res) => {
        res.status(404).json({
            success: false,
            message: "Endpoint not found"
        });
    });

    app.use(errorHandler);

    return app;
}

const app = createApp();
export default app;
