import express from "express";
import cors from "cors";
import helmet from "helmet";
import dotenv from "dotenv";

import healthRoutes from "./routes/health.routes.js";
import groupRoutes from "./routes/group.routes.js";
import invitationRoutes from "./routes/invitation.routes.js";
import errorHandler from "./middleware/error.middleware.js";

dotenv.config();

const app = express();

// Security middleware
app.use(helmet());

// CORS middleware
app.use(cors({
    origin: process.env.FRONTEND_ORIGIN
        || "http://localhost:5173"
}));

// Parse JSON request bodies 
app.use(express.json());

// Health check route
app.use("/health", healthRoutes);

app.use("/api/groups", groupRoutes);

app.use("/api/invitations", invitationRoutes);

// Root endpoint
app.get("/", (req, res) => {
    res.status(200).json({
        success: true,
        message: "CircleUp Group Service is running"
    });
});

// Handle unknown endpoints
app.use((req, res) => {
    res.status(404).json({
        success: false,
        message: "Endpoint not found"
    });
});

// Centralized REST error handler
app.use(errorHandler);

export default app;
