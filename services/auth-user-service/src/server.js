
import dotenv from "dotenv";
import app from "./app.js";
import { startGrpcServer } from "./grpc/grpc.server.js";
dotenv.config();
const PORT = process.env.PORT || 5001;
app.listen(PORT, "0.0.0.0", () => {
    console.log(`Auth REST server running on port ${PORT}`);
});

startGrpcServer();
