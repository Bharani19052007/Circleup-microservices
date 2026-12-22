
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(
    __dirname,
    "../proto/group.proto"
);

const CA_PATH = path.join(
    __dirname,
    "../../certs/circleup-ca.pem"
);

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

const serviceToken = process.env.MEDIA_SERVICE_TOKEN;

if (!host || !port) {
    throw new Error("Group Service configuration missing");
}

if (!serviceToken) {
    throw new Error("Media service authentication token missing");
}

if (!fs.existsSync(CA_PATH)) {
    throw new Error("CircleUp Root CA certificate not found");
}

const rootCert = fs.readFileSync(CA_PATH);

const credentials = grpc.credentials.createSsl(rootCert);

const groupClient = new groupProto.GroupService(
    `${host}:${port}`,
    credentials
);

export function createServiceMetadata() {
    const metadata = new grpc.Metadata();

    metadata.add("x-service-token", serviceToken);

    return metadata;
}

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
                "Group Service TLS connection established"
            );
        }
    }
);

export default groupClient;
