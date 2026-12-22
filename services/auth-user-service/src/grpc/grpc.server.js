
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
    getUserProfileHandler,
    getUsersByIdsHandler
} from "./handlers/auth.handler.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(__dirname, "../proto/auth.proto");

const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition);
const authPackage = protoDescriptor.circleup.auth.v1;

const grpcServer = new grpc.Server();

grpcServer.addService(authPackage.AuthService.service, {
    GetUserProfile: getUserProfileHandler,
    GetUsersByIds: getUsersByIdsHandler
});

const startGrpcServer = (port = process.env.GRPC_PORT || 50051) => {
    grpcServer.bindAsync(
        `0.0.0.0:${port}`,
        grpc.ServerCredentials.createInsecure(),
        (error, boundPort) => {
            if (error) {
                console.error("Failed to start gRPC server:", error);
                return;
            }

            console.log(`Auth gRPC server running on port ${boundPort}`);
        }
    );
};

export { grpcServer, startGrpcServer };
