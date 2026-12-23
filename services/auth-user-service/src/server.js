import dotenv from "dotenv";
import app from "./app.js";

dotenv.config();

const PORT = process.env.PORT || 5001;

const grpcEnabled =
    process.env.AUTH_GRPC_ENABLED === "true";

// Start REST server
app.listen(PORT, "0.0.0.0", () => {
    console.log(`Auth REST server running on port ${PORT}`);
});

// Start gRPC server only when explicitly enabled
if (grpcEnabled) {

    const { startGrpcServer } =
        await import("./grpc/grpc.server.js");

    startGrpcServer();

} else {

    console.log("Auth gRPC server disabled");

}
