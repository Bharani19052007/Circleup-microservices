
import "dotenv/config";
import app from "./app.js";
import { startMediaGrpcServer } from "./grpc/mediaServer.js";

const PORT = process.env.PORT || 5004;
const HOST = "0.0.0.0";

app.listen(PORT, HOST, () => {
    console.log(`Media Service running on port ${PORT}`);
});

startMediaGrpcServer();
