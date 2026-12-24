import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({
    path: path.resolve(__dirname, "../.env")
});

const { default: app } = await import("./app.js");

const PORT = process.env.PORT || 5001;
const grpcEnabled = process.env.AUTH_GRPC_ENABLED === "true";

if (grpcEnabled) {
    try {
        const { startGrpcServer } = await import("./grpc/grpc.server.js");
        await startGrpcServer();
    } catch (error) {
        console.error("Auth gRPC startup failed:", error.message);
        process.exit(1);
    }
} else {
    console.log("Auth gRPC server disabled");
}

app.listen(PORT, "0.0.0.0", () => {
    console.log(`Auth REST server running on port ${PORT}`);
});
