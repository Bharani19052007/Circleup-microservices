
import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Resolve current directory
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Shared Location protobuf
const PROTO_PATH = path.resolve(
    __dirname,
    "../../../../proto/location.proto"
);

// Verify protobuf exists
if (!fs.existsSync(PROTO_PATH)) {
    throw new Error("Location proto file not found");
}

// Load protobuf definition
const packageDefinition = protoLoader.loadSync(
    PROTO_PATH,
    {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true
    }
);

// Load Location Service package
const grpcObject = grpc.loadPackageDefinition(
    packageDefinition
);

const locationProto = grpcObject.circleup?.location?.v1;

// Validate service definition
if (!locationProto?.LocationService?.service) {
    throw new Error(
        "LocationService definition not found"
    );
}

// Reusable gRPC client
let locationClient;

// Create secure client
function getLocationClient() {

    if (locationClient) {
        return locationClient;
    }

    const host =
        process.env.LOCATION_GRPC_HOST ||
        "location-service";

    const port =
        process.env.LOCATION_GRPC_PORT ||
        "50053";

    if (!/^[\w.-]+$/.test(host) || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        throw new Error("Invalid Location gRPC address");
    }

    const caPath =
        process.env.LOCATION_GRPC_CA_PATH;

    if (!caPath || !fs.existsSync(caPath)) {
        throw new Error(
            "Location gRPC trusted CA is missing"
        );
    }

    // Load trusted Root CA
    const rootCA = fs.readFileSync(caPath);

    // Configure one-way TLS
    const credentials =
        grpc.credentials.createSsl(rootCA);

    // Create Location Service client
    locationClient = new locationProto.LocationService(
        `${host}:${port}`,
        credentials, { "grpc.enable_retries": 0 }
    );

    return locationClient;
}

export {
    grpc,
    locationProto,
    PROTO_PATH,
    getLocationClient
};

export function closeLocationClient() {
    locationClient?.close();
    locationClient = undefined;
}
