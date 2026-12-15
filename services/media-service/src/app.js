
import express from "express";
import cors from "cors";
import helmet from "helmet";

import mediaRoutes from "./routes/mediaRoutes.js";

const app = express();

// Middlewares
app.use(cors());
app.use(helmet());
app.use(express.json());

// Health check API
app.get("/health", (req, res) => {
    res.status(200).json({
        success: true,
        message: "CircleUp Media Service is running!"
    });
});

// Media routes
app.use("/api/media", mediaRoutes);

export default app;
