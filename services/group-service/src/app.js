import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";

import healthRoutes from "./routes/health.routes.js";
import groupRoutes from "./routes/group.routes.js";
import invitationRoutes from "./routes/invitation.routes.js";
import { configuration, mountCalls } from "./calls/http.js";
import { requestId } from "./middleware/requestId.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { errorHandler } from "./middleware/error.middleware.js";

dotenv.config();

const parseAllowedOrigins = (env = process.env) => {
    const raw = (env.CORS_ORIGIN || env.FRONTEND_ORIGIN || "").trim();
    if (raw) {
        return raw.split(",").map((item) => item.trim()).filter(Boolean);
    }

    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    return isProd ? [] : ["http://localhost:5173"];
};

/**
 * Create Group Service Express application with rate limiting, CORS allowlist, calling routes, and JSON error handling.
 */
export function createApp(deps = {}) {
    const app = express();
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();
    const groupRateLimit = deps.rateLimit ?? createRateLimiter({
        windowMs: 60 * 1000,
        max: Number(process.env.GROUP_RATE_LIMIT_MAX || 120),
        message: "Too many group requests, please try again later"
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

    // Mount before express.json() so /api/webhooks/livekit receives its raw signed body.
    mountCalls(app, deps.callsConfig ?? configuration(process.env), deps.callsOverrides);

    app.use(express.json({ limit: "32kb" }));

    app.use("/health", healthRoutes);
    app.use("/api/groups", groupRateLimit, deps.groupRoutes ?? groupRoutes);
    app.use("/api/invitations", groupRateLimit, deps.invitationRoutes ?? invitationRoutes);

    app.get("/", (req, res) => {
        res.status(200).json({
            success: true,
            message: "CircleUp Group Service is running"
        });
    });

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
