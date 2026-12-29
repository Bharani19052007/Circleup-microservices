import "dotenv/config";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import grpc from "@grpc/grpc-js";
import loader from "@grpc/proto-loader";
import {
    findReusedKeyName,
    isValidHexKey
} from "./grpc.keys.js";


// ==========================================
// 1. GRPC CLIENT CONFIGURATION
// ==========================================

const channels = new Map();

const targets = {
    AUTH: [
        "auth-user-service",
        50051,
        "auth.proto",
        root => root.circleup.auth.v1.AuthService
    ],

    MEDIA: [
        "media-service",
        50054,
        "media.proto",
        root => root.circleup.media.v1.MediaService
    ]
};


// ==========================================
// 2. SERVICE KEY VALIDATION
// ==========================================


// ==========================================
// 3. UUID VALIDATION
// ==========================================

export function checkId(id) {

    if (
        typeof id !== "string" ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
    ) {
        throw new TypeError("Expected a UUID");
    }

    return id;
}


// ==========================================
// 4. CREATE SECURE GRPC CHANNEL
// ==========================================

function channel(peer, method) {
    const status = peer === "AUTH" && method === "checkUserStatus";
    const cacheKey = status ? "AUTH_STATUS" : peer;

    if (channels.has(cacheKey)) {
        return channels.get(cacheKey);
    }

    const [
        defaultHost,
        defaultPort,
        file,
        service
    ] = targets[peer];

    const host =
        process.env[peer + "_GRPC_HOST"] ||
        defaultHost;

    const port = Number(
        process.env[peer + "_GRPC_PORT"] ||
        defaultPort
    );

    if (
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        !/^[\w.-]+$/.test(host)
    ) {
        throw new Error(
            "Invalid " + peer + " gRPC address"
        );
    }

    const path = new URL(
        "../../../../proto/" + file,
        import.meta.url
    );

    const definition = loader.loadSync(
        fileURLToPath(status ? new URL("./auth-status.proto", import.meta.url) : path),
        {
            keepCase: true,
            longs: String,
            defaults: false,
            oneofs: true
        }
    );

    const Client = service(
        grpc.loadPackageDefinition(definition)
    );

    // Load shared trusted Root CA
    const ca = readFileSync(
        process.env[peer + "_GRPC_CA_PATH"] ||
        "/app/certs/circleup-ca.pem"
    );

    // Create TLS-secured gRPC client
    const client = new Client(
        host + ":" + port,
        grpc.credentials.createSsl(ca),
        {
            "grpc.enable_retries": 0
        }
    );

    channels.set(cacheKey, client);

    return client;
}


// ==========================================
// 5. EXECUTE AUTHENTICATED GRPC REQUEST
// ==========================================

export async function callPeer(
    peer,
    method,
    request
) {

    if (!Object.hasOwn(targets, peer)) {
        throw new Error("Unknown gRPC peer");
    }

    const name =
        "GROUP_TO_" + peer + "_GRPC_KEY";

    const key = process.env[name];


    // Validate outgoing service key
    if (!isValidHexKey(key)) {
        throw new Error("Invalid " + name);
    }


    // Prevent reuse of incoming or outgoing keys
    if (findReusedKeyName(name, key) !== null) {
        throw new Error(
            "Use distinct service keys for each direction"
        );
    }


    // Attach service authentication metadata
    const meta = new grpc.Metadata();

    meta.set(
        "x-service-name",
        "group-service"
    );

    meta.set(
        "x-service-key",
        key
    );


    // Get secure gRPC client
    const client = channel(peer, method);


    // Execute RPC with a 5-second deadline
    return new Promise((resolve, reject) => {

        client[method](
            request,
            meta,
            {
                deadline: Date.now() + 5000
            },
            (err, result) =>
                err ? reject(Object.assign(new Error(peer + " operation failed"), { code: err.code })) : resolve(result)
        );

    });
}


// ==========================================
// 6. CLOSE ALL GRPC CONNECTIONS
// ==========================================

export function closePeers() {

    for (const client of channels.values()) {
        client.close();
    }

    channels.clear();
}