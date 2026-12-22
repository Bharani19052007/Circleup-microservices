
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(
    __dirname,
    "../proto/group.proto"
);

// Root CA certificate path
const CA_PATH = path.join(
    __dirname,
    "../../certs/circleup-ca.pem"
);

// Load Group Service proto
const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const groupProto = grpc.loadPackageDefinition(
    packageDefinition
).circleup.group.v1;

const host = process.env.GROUP_GRPC_HOST;
const port = process.env.GROUP_GRPC_PORT;

if (!host || !port) {
    throw new Error("Group Service gRPC configuration is missing");
}

// Verify Root CA certificate exists
if (!fs.existsSync(CA_PATH)) {
    throw new Error("CircleUp Root CA certificate not found");
}

// Read Root CA certificate
const rootCert = fs.readFileSync(CA_PATH);

// Create TLS credentials with certificate verification
const credentials = grpc.credentials.createSsl(rootCert);

// Create Group Service gRPC client
const groupClient = new groupProto.GroupService(
    `${host}:${port}`,
    credentials
);

// Check Group Service connection
groupClient.waitForReady(
    new Date(Date.now() + 5000),
    (error) => {
        if (error) {
            console.error(
                "Group Service TLS connection failed:",
                error.message
            );
        } else {
            console.log(
                "Group Service TLS connection established successfully"
            );
        }
    }
);

export default groupClient;
