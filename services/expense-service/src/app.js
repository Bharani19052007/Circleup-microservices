import express from "express";
import cors from "cors";
import helmet from "helmet";
import requestId from "./middleware/requestId.js";
import errorHandler from "./middleware/error.middleware.js";
import { checkDbReadiness as defaultCheckDbReadiness } from "./config/db.js";
import { createExpenseRouter } from "./routes/expense.routes.js";
import { createRateLimiter } from "./middleware/rateLimit.js";

export function parseAllowedOrigins(env = process.env) {
    const raw = (env.CORS_ORIGIN || env.FRONTEND_ORIGIN || "").trim();
    if (raw) {
        return raw.split(",").map((s) => s.trim()).filter(Boolean);
    }
    const isProd = (env.NODE_ENV || "").trim().toLowerCase() === "production";
    return isProd ? [] : ["http://localhost:5173"];
}

export function createApp(deps = {}) {
    const app = express();
    const allowedOrigins = deps.allowedOrigins ?? parseAllowedOrigins();
    const globalLimit = deps.globalLimit ?? createRateLimiter({
        windowMs: 60_000,
        max: Number(process.env.EXPENSE_GLOBAL_RATE_LIMIT_MAX || 240),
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
            service: "expense-service",
            status: "UP"
        });
    });

    const readinessProbe = deps.checkDbReadiness ?? (() => defaultCheckDbReadiness(deps.pool));
    app.get("/ready", async (req, res) => {
        const dbResult = await readinessProbe();
        if (dbResult?.ok) {
            return res.status(200).json({
                success: true,
                service: "expense-service",
                status: "READY",
                database: "UP"
            });
        }
        return res.status(503).json({
            success: false,
            service: "expense-service",
            status: "NOT_READY",
            database: "DOWN"
        });
    });

    const router = deps.expenseRouter ?? createExpenseRouter(deps);
    app.use("/api/expenses", globalLimit, router);

    app.use((req, res) => {
        res.status(404).json({ success: false, message: "Endpoint not found" });
    });

    app.use(errorHandler);
    return app;
}

const app = createApp();
export default app;
