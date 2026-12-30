import express from "express";
import cors from "cors";
import helmet from "helmet";
import requestId from "./middleware/requestId.js";
import errorHandler from "./middleware/error.middleware.js";
import { checkDbReadiness as defaultCheckDbReadiness } from "./config/db.js";
import { createPaymentRouter, createWebhookRouter } from "./routes/payment.routes.js";
import { createPaymentService } from "./services/payment.service.js";
import { createRateLimiter } from "./middleware/rateLimit.js";

export function parseAllowedOrigins(env = process.env) {
    const raw = (env.CORS_ORIGIN || env.FRONTEND_ORIGIN || "").trim();
    if (raw) return raw.split(",").map((s) => s.trim()).filter(Boolean);
    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    return isProd ? [] : ["http://localhost:5173"];
}

export function createApp(deps = {}) {
    const app = express();
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();
    const paymentService = deps.paymentService ?? createPaymentService(deps);
    const globalLimit = deps.globalLimit ?? createRateLimiter({
        windowMs: 60_000,
        max: Number(process.env.PAYMENT_GLOBAL_RATE_LIMIT_MAX || 240),
        message: "Too many requests, please try again later"
    });

    app.use(helmet());
    app.use(requestId);
    app.use(cors({
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
            return callback(null, false);
        }
    }));

    // Mount webhook routes BEFORE express.json() so HMAC verification receives untouched raw bytes.
    const webhookRouter = deps.webhookRouter ?? createWebhookRouter({ ...deps, paymentService });
    app.use("/api/payments/webhooks", webhookRouter);

    app.use(express.json({ limit: "32kb" }));

    app.get("/health", (req, res) => {
        res.status(200).json({
            success: true,
            service: "payment-service",
            status: "UP",
            sandboxMode: true
        });
    });

    const readinessProbe = deps.checkDbReadiness ?? (() => defaultCheckDbReadiness(deps.pool));
    app.get("/ready", async (req, res) => {
        const dbResult = await readinessProbe();
        if (dbResult?.ok) {
            return res.status(200).json({
                success: true,
                service: "payment-service",
                status: "READY",
                database: "UP"
            });
        }
        return res.status(503).json({
            success: false,
            service: "payment-service",
            status: "NOT_READY",
            database: "DOWN"
        });
    });

    const router = deps.paymentRouter ?? createPaymentRouter({ ...deps, paymentService });
    app.use("/api/payments", globalLimit, router);

    app.use((req, res) => {
        res.status(404).json({ success: false, message: "Endpoint not found" });
    });

    app.use(errorHandler);
    return app;
}

export default createApp;
