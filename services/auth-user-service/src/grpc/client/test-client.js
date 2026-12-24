
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({
    path: path.resolve(__dirname, "../../../.env")
});

const PROTO_PATH = path.resolve(__dirname, "../../proto/auth.proto");
const CA_PATH = path.resolve(__dirname, "../../../certs/circleup-ca.pem");

const GROUP_KEY = process.env.GROUP_TO_AUTH_GRPC_KEY;

if (!/^[a-fA-F0-9]{64}$/.test(GROUP_KEY ?? "")) {
    throw new Error("Invalid GROUP_TO_AUTH_GRPC_KEY configuration");
}

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
const AuthService = protoDescriptor.circleup.auth.v1.AuthService;

const caCertificate = fs.readFileSync(CA_PATH);
const credentials = grpc.credentials.createSsl(caCertificate);

const client = new AuthService(
    "localhost:50051",
    credentials,
    {
        "grpc.ssl_target_name_override": "auth-user-service",
        "grpc.default_authority": "auth-user-service"
    }
);

const userId = "5856fb28-03b3-4b71-824c-583ffa645cb7";

const userIds = [
    "5856fb28-03b3-4b71-824c-583ffa645cb7"
];

const createMetadata = (serviceName, key) => {
    const metadata = new grpc.Metadata();

    metadata.set("x-service-name", serviceName);
    metadata.set("x-service-key", key);

    return metadata;
};

const testGetUserProfile = () => {
    console.log("\n--- Test 1: Valid Group Service Authentication ---");

    client.GetUserProfile(
        { user_id: userId },
        createMetadata("group-service", GROUP_KEY),
        (error, response) => {
            if (error) {
                console.error("FAIL:", error.message);
            } else {
                console.log("PASS: Group Service authenticated.");
                console.log("User Profile:");
                console.log(JSON.stringify(response.profile, null, 2));
            }

            testInvalidKey();
        }
    );
};

const testInvalidKey = () => {
    console.log("\n--- Test 2: Invalid Authentication Key ---");

    const invalidKey =
        `${GROUP_KEY[0] === "0" ? "1" : "0"}${GROUP_KEY.slice(1)}`;

    client.GetUserProfile(
        { user_id: userId },
        createMetadata("group-service", invalidKey),
        (error) => {
            if (error?.code === grpc.status.UNAUTHENTICATED) {
                console.log("PASS: Invalid key rejected.");
            } else {
                console.error("FAIL: Unexpected response:", error?.message);
            }

            testUnauthorizedService();
        }
    );
};

const testUnauthorizedService = () => {
    console.log("\n--- Test 3: Unauthorized Service ---");

    client.GetUserProfile(
        { user_id: userId },
        createMetadata("media-service", GROUP_KEY),
        (error) => {
            if (error?.code === grpc.status.UNAUTHENTICATED) {
                console.log("PASS: Unauthorized service rejected.");
            } else {
                console.error("FAIL: Unexpected response:", error?.message);
            }

            testGetUsersByIds();
        }
    );
};

const testGetUsersByIds = () => {
    console.log("\n--- Test 4: GetUsersByIds ---");

    client.GetUsersByIds(
        { user_ids: userIds },
        createMetadata("group-service", GROUP_KEY),
        (error, response) => {
            if (error) {
                console.error("FAIL:", error.message);
            } else {
                console.log("PASS: GetUsersByIds authenticated.");
                console.log("Profiles:");
                console.log(JSON.stringify(response.profiles, null, 2));
            }

            client.close();
        }
    );
};

client.waitForReady(Date.now() + 5000, (connectionError) => {
    if (connectionError) {
        console.error("TLS connection failed:", connectionError.message);
        client.close();
        return;
    }

    console.log("Connected to Auth gRPC server using TLS!");

    testGetUserProfile();
});
