import * as grpc from "@grpc/grpc-js";
import * as protoLoader from "@grpc/proto-loader";

import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

// 1. Get current file directory
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 2. Resolve shared proto file path
const PROTO_PATH = path.resolve(
    __dirname,
    "../../../../proto/group.proto"
);

// 3. Verify proto file exists
if (!fs.existsSync(PROTO_PATH)) {
    throw new Error(
        `Group proto file not found: ${PROTO_PATH}`
    );
}

// 4. Load proto definition
const packageDefinition = protoLoader.loadSync(
    PROTO_PATH,
    {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: false,
        oneofs: true
    }
);

// 5. Load gRPC package
const grpcObject = grpc.loadPackageDefinition(
    packageDefinition
);

// 6. Access Group Service package
const groupProto = grpcObject.circleup?.group?.v1;

// 7. Validate service definition
if (!groupProto?.GroupService?.service) {
    throw new Error(
        "GroupService definition not found in group.proto"
    );
}

// 8. Export configuration
export {
    grpc,
    groupProto,
    PROTO_PATH
};