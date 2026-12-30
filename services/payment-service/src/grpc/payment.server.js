import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import {
    validatePeerConfig,
    extractSingleMetadataValue,
    isValidServiceKey,
    timingSafeHexEquals
} from "../utils/grpcUtils.js";
import { AppError } from "../utils/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../proto/payment.proto");

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const paymentProto = grpc.loadPackageDefinition(packageDef).circleup.payment.v1;

const CALLER_ALLOWLIST = {
    "auth-user-service": new Set(["NotifyAccountLifecycle", "CheckUserHasPendingPayments"]),
    "group-service": new Set(["GetGroupPaymentSummary", "CheckUserHasPendingPayments"])
};

function authorizeCaller(call, rpcName, keys) {
    const serviceName = extractSingleMetadataValue(call.metadata, "x-service-name");
    const serviceKey = extractSingleMetadataValue(call.metadata, "x-service-key");
    if (!serviceName || !serviceKey || !isValidServiceKey(serviceKey)) {
        throw { code: grpc.status.UNAUTHENTICATED, details: "Invalid service credentials" };
    }
    const expectedKey = keys[serviceName];
    if (!expectedKey || !timingSafeHexEquals(serviceKey, expectedKey)) {
        throw { code: grpc.status.UNAUTHENTICATED, details: "Invalid service credentials" };
    }
    const allowed = CALLER_ALLOWLIST[serviceName];
    if (!allowed || !allowed.has(rpcName)) {
        throw { code: grpc.status.PERMISSION_DENIED, details: "Caller not permitted for this RPC" };
    }
}

function mapGrpcError(err) {
    if (err && typeof err.code === "number" && err.details) return err;
    if (err instanceof AppError) {
        const status = err.statusCode === 400
            ? grpc.status.INVALID_ARGUMENT
            : err.statusCode === 401
            ? grpc.status.UNAUTHENTICATED
            : err.statusCode === 403
            ? grpc.status.PERMISSION_DENIED
            : err.statusCode === 503
            ? grpc.status.UNAVAILABLE
            : grpc.status.INTERNAL;
        return { code: status, details: status === grpc.status.INTERNAL ? "Internal server error" : err.message };
    }
    return { code: grpc.status.INTERNAL, details: "Internal server error" };
}

export function validatePaymentGrpcConfig(env = process.env) {
    const host = env.GRPC_HOST || "0.0.0.0";
    const port = Number(env.GRPC_PORT ?? 50057);
    const certPath = env.GRPC_TLS_CERT_PATH;
    const keyPath = env.GRPC_TLS_KEY_PATH;
    validatePeerConfig(env);

    const authKey = env.AUTH_TO_PAYMENT_GRPC_KEY?.trim();
    const groupKey = env.GROUP_TO_PAYMENT_GRPC_KEY?.trim();
    const minPort = (env.NODE_ENV || "").trim().toLowerCase() === "test" ? 0 : 1;

    if (!Number.isInteger(port) || port < minPort || port > 65535) {
        throw new Error("Invalid Payment GRPC_PORT");
    }
    if (!isValidServiceKey(authKey) || !isValidServiceKey(groupKey)) {
        throw new Error("AUTH_TO_PAYMENT_GRPC_KEY and GROUP_TO_PAYMENT_GRPC_KEY must be distinct 64-hex values");
    }
    const all = [
        authKey.toLowerCase(),
        groupKey.toLowerCase(),
        env.PAYMENT_TO_AUTH_GRPC_KEY.trim().toLowerCase(),
        env.PAYMENT_TO_GROUP_GRPC_KEY.trim().toLowerCase(),
        env.PAYMENT_TO_EXPENSE_GRPC_KEY.trim().toLowerCase()
    ];
    if (new Set(all).size !== all.length) {
        throw new Error("All directional Payment gRPC keys must be mutually distinct");
    }
    if (!certPath || !keyPath || !fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
        throw new Error("Payment gRPC TLS certificate files missing");
    }
    return {
        host,
        port,
        certPath,
        keyPath,
        keys: { "auth-user-service": authKey, "group-service": groupKey }
    };
}

export function createPaymentGrpcServer({ paymentService, keys }) {
    if (!paymentService || !keys?.["auth-user-service"] || !keys?.["group-service"]) {
        throw new Error("paymentService and distinct directional keys are required");
    }
    const server = new grpc.Server();
    server.addService(paymentProto.PaymentService.service, {
        GetGroupPaymentSummary: async (call, callback) => {
            try {
                authorizeCaller(call, "GetGroupPaymentSummary", keys);
                const res = await paymentService.getGroupSummaryForGrpc({
                    groupId: call.request?.group_id,
                    currency: call.request?.currency || "INR"
                });
                callback(null, res);
            } catch (err) {
                callback(mapGrpcError(err));
            }
        },
        CheckUserHasPendingPayments: async (call, callback) => {
            try {
                authorizeCaller(call, "CheckUserHasPendingPayments", keys);
                const res = await paymentService.checkUserHasPendingForGrpc({
                    userId: call.request?.user_id,
                    groupId: call.request?.group_id || null
                });
                callback(null, res);
            } catch (err) {
                callback(mapGrpcError(err));
            }
        },
        NotifyAccountLifecycle: async (call, callback) => {
            try {
                authorizeCaller(call, "NotifyAccountLifecycle", keys);
                const res = await paymentService.handleAccountLifecycleEvent(call.request || {});
                callback(null, res);
            } catch (err) {
                callback(mapGrpcError(err));
            }
        }
    });
    return server;
}

export async function startPaymentGrpcServer({ paymentService, env = process.env } = {}) {
    const cfg = validatePaymentGrpcConfig(env);
    const server = createPaymentGrpcServer({ paymentService, keys: cfg.keys });
    const creds = grpc.ServerCredentials.createSsl(null, [{
        private_key: fs.readFileSync(cfg.keyPath),
        cert_chain: fs.readFileSync(cfg.certPath)
    }], false);

    const boundPort = await new Promise((resolve, reject) => {
        server.bindAsync(`${cfg.host}:${cfg.port}`, creds, (err, port) => {
            if (err) return reject(err);
            resolve(port);
        });
    });

    return {
        server,
        port: boundPort,
        stop: () => new Promise((resolve) => server.tryShutdown(() => resolve()))
    };
}
