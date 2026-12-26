import express from "express";
import cors from "cors";
import authRouter from "./routes/auth.routes.js";
import requestId from "./middleware/requestId.js";

const app = express();

app.use(requestId);

app.use(express.json());

app.use(cors({
    origin: "http://localhost:5173"
}));

app.use("/api/auth", authRouter);

export default app;
