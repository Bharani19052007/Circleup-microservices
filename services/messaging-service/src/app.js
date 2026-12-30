import express from "express";
import cors from "cors";
import helmet from "helmet";

import requestId from "./middleware/requestId.js";
import errorHandler from "./middleware/error.middleware.js";
import { checkDbReadiness as defaultCheckDbReadiness } from "./config/db.js";
import { checkRedisReadiness as defaultCheckRedisReadiness } from "./config/redis.js";
import { createMessagingRouter } from "./routes/messaging.routes.js";
import { createRateLimiter } from "./middleware/rateLimit.js";
import { createRedisHttpRateLimiter } from "./socket/redisRateLimit.js";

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
    const redisRuntime = deps.redisRuntime ?? null;
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();
    const globalLimit = deps.globalLimit ?? (redisRuntime
        ? createRedisHttpRateLimiter({
            redisClient: redisRuntime.cmdClient,
            prefix: redisRuntime.prefix,
            name: "global",
            windowMs: 60 * 1000,
            max: Number(process.env.MESSAGING_GLOBAL_RATE_LIMIT_MAX || 300),
            message: "Too many requests, please try again later",
            failClosed: true
        })
        : createRateLimiter({
            windowMs: 60 * 1000,
            max: Number(process.env.MESSAGING_GLOBAL_RATE_LIMIT_MAX || 300),
            message: "Too many requests, please try again later"
        }));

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

    const readinessProbe = deps.checkDbReadiness ?? defaultCheckDbReadiness;
    const redisReadinessProbe = deps.checkRedisReadiness ?? defaultCheckRedisReadiness;
    app.get("/ready", async (req, res) => {
        const [dbResult, redisResult] = await Promise.all([
            readinessProbe(),
            redisReadinessProbe(redisRuntime)
        ]);
        const dbUp = Boolean(dbResult?.ok);
        const redisOk = Boolean(redisResult?.ok);
        const redisStatus = redisResult?.status || (redisRuntime ? "DOWN" : "DISABLED");
        if (dbUp && redisOk) {
            return res.status(200).json({
                success: true,
                service: "messaging-service",
                status: "READY",
                database: "UP",
                redis: redisStatus
            });
        }
        return res.status(503).json({
            success: false,
            service: "messaging-service",
            status: "NOT_READY",
            database: dbUp ? "UP" : "DOWN",
            redis: redisStatus
        });
    });

    const messagingRouter = deps.messagingRouter ?? createMessagingRouter({ ...deps, redisRuntime });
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
