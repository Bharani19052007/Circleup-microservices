import path from "node:path";
import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import {
    AppError,
    createTlsClientConfig,
    loadProtoFile
} from "../utils/grpcUtils.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "../..");
const PROTO_PATH = path.resolve(__dirname, "../../../../proto/location.proto");

const grpcObject = loadProtoFile(PROTO_PATH);
const locationProto = grpcObject.circleup?.location?.v1;

if (!locationProto?.LocationService?.service) {
    throw new Error("LocationService definition not found in location.proto");
}

let cachedClient = null;
let cachedSignature = null;

export function getLocationClient() {
    const tlsConfig = createTlsClientConfig({
        host: process.env.LOCATION_GRPC_HOST || "location-service",
        port: process.env.LOCATION_GRPC_PORT || "50053",
        caPathRaw: process.env.LOCATION_GRPC_CA_PATH,
        baseDir: SERVICE_DIR,
        tlsServerName: process.env.LOCATION_GRPC_TLS_SERVER_NAME,
        nodeEnv: process.env.NODE_ENV,
        errorCode: "LOCATION_CONFIG_ERROR"
    });

    if (cachedClient && cachedSignature === tlsConfig.signature) {
        return cachedClient;
    }

    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }

    cachedClient = new locationProto.LocationService(
        tlsConfig.address,
        tlsConfig.credentials,
        tlsConfig.clientOptions
    );
    cachedSignature = tlsConfig.signature;

    return cachedClient;
}

export function closeLocationClient() {
    if (cachedClient) {
        cachedClient.close();
        cachedClient = null;
        cachedSignature = null;
    }
}

export {
    grpc,
    locationProto,
    PROTO_PATH,
    AppError
};
