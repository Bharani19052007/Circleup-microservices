
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(__dirname, "../../proto/auth.proto");

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
const AuthService = protoDescriptor.circleup.auth.v1.AuthService;

const client = new AuthService(
    "localhost:50051",
    grpc.credentials.createInsecure()
);

const userId = "5856fb28-03b3-4b71-824c-583ffa645cb7";

client.waitForReady(Date.now() + 5000, (connectionError) => {
    if (connectionError) {
        console.error("Connection failed:", connectionError.message);
        client.close();
        return;
    }

    console.log("Connected to Auth gRPC server!");

    client.GetUserProfile({ user_id: userId }, (error, response) => {
        if (error) {
            console.error("RPC Error:", error.message);
        } else {
            console.log("User Profile:");
            console.log(JSON.stringify(response.profile, null, 2));
        }

        client.close();
    });
});


