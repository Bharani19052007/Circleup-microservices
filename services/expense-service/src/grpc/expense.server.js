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
const PROTO_PATH = path.resolve(__dirname, "../proto/expense.proto");

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const expenseProto = grpc.loadPackageDefinition(packageDef).circleup.expense.v1;

const CALLER_ALLOWLIST = {
    "auth-user-service": new Set(["NotifyAccountLifecycle", "CheckUserHasUnsettledBalance"]),
    "group-service": new Set(["GetGroupExpenseSummary", "CheckUserHasUnsettledBalance"]),
    "payment-service": new Set(["ConfirmVerifiedPaymentSettlement", "RecordPaymentRefundCompensation"])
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
    if (err && typeof err.code === "number" && err.details) {
        return err;
    }
    if (err instanceof AppError) {
        const status = err.statusCode === 400
            ? grpc.status.INVALID_ARGUMENT
            : err.statusCode === 401
            ? grpc.status.UNAUTHENTICATED
            : err.statusCode === 403
            ? grpc.status.PERMISSION_DENIED
            : err.statusCode === 409
            ? grpc.status.FAILED_PRECONDITION
            : err.statusCode === 503
            ? grpc.status.UNAVAILABLE
            : grpc.status.INTERNAL;
        return { code: status, details: status === grpc.status.INTERNAL ? "Internal server error" : err.message };
    }
    return { code: grpc.status.INTERNAL, details: "Internal server error" };
}

export function validateExpenseGrpcConfig(env = process.env) {
    const host = env.GRPC_HOST || "0.0.0.0";
    const port = Number(env.GRPC_PORT ?? 50056);
    const certPath = env.GRPC_TLS_CERT_PATH;
    const keyPath = env.GRPC_TLS_KEY_PATH;
    validatePeerConfig(env);
    const authToExpenseKey = env.AUTH_TO_EXPENSE_GRPC_KEY?.trim();
    const groupToExpenseKey = env.GROUP_TO_EXPENSE_GRPC_KEY?.trim();
    const paymentToExpenseKey = env.PAYMENT_TO_EXPENSE_GRPC_KEY?.trim();
    const minPort = (env.NODE_ENV || "").trim().toLowerCase() === "test" ? 0 : 1;

    if (!Number.isInteger(port) || port < minPort || port > 65535) {
        throw new Error("Invalid Expense GRPC_PORT");
    }
    if (!isValidServiceKey(authToExpenseKey) || !isValidServiceKey(groupToExpenseKey)) {
        throw new Error("AUTH_TO_EXPENSE_GRPC_KEY and GROUP_TO_EXPENSE_GRPC_KEY must be distinct 64-hex values");
    }
    if (paymentToExpenseKey && !isValidServiceKey(paymentToExpenseKey)) {
        throw new Error("PAYMENT_TO_EXPENSE_GRPC_KEY must be a 64-hex value when configured");
    }
    if (authToExpenseKey.toLowerCase() === groupToExpenseKey.toLowerCase()) {
        throw new Error("AUTH_TO_EXPENSE_GRPC_KEY and GROUP_TO_EXPENSE_GRPC_KEY must be distinct");
    }
    if (!certPath || !keyPath || !fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
        throw new Error("Expense gRPC TLS certificate files missing");
    }

    return {
        host,
        port,
        certPath,
        keyPath,
        keys: {
            "auth-user-service": authToExpenseKey,
            "group-service": groupToExpenseKey,
            ...(paymentToExpenseKey ? { "payment-service": paymentToExpenseKey } : {})
        }
    };
}

export function createExpenseGrpcServer({ expenseService, keys }) {
    if (!expenseService || !keys?.["auth-user-service"] || !keys?.["group-service"]) {
        throw new Error("expenseService and distinct directional keys are required");
    }
    const server = new grpc.Server();
    server.addService(expenseProto.ExpenseService.service, {
        GetGroupExpenseSummary: async (call, callback) => {
            try {
                authorizeCaller(call, "GetGroupExpenseSummary", keys);
                const res = await expenseService.getGroupSummaryForGrpc({
                    groupId: call.request?.group_id,
                    currency: call.request?.currency || "INR"
                });
                callback(null, res);
            } catch (err) {
                callback(mapGrpcError(err));
            }
        },
        CheckUserHasUnsettledBalance: async (call, callback) => {
            try {
                authorizeCaller(call, "CheckUserHasUnsettledBalance", keys);
                const res = await expenseService.checkUserHasUnsettledBalanceForGrpc({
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
                const res = await expenseService.handleAccountLifecycleEvent(call.request || {});
                callback(null, res);
            } catch (err) {
                callback(mapGrpcError(err));
            }
        },
        ConfirmVerifiedPaymentSettlement: async (call, callback) => {
            try {
                authorizeCaller(call, "ConfirmVerifiedPaymentSettlement", keys);
                const res = await expenseService.confirmVerifiedPaymentSettlementForGrpc(call.request || {});
                callback(null, res);
            } catch (err) {
                callback(mapGrpcError(err));
            }
        },
        RecordPaymentRefundCompensation: async (call, callback) => {
            try {
                authorizeCaller(call, "RecordPaymentRefundCompensation", keys);
                const res = await expenseService.recordPaymentRefundCompensationForGrpc(call.request || {});
                callback(null, res);
            } catch (err) {
                callback(mapGrpcError(err));
            }
        }
    });
    return server;
}

export async function startExpenseGrpcServer({ expenseService, env = process.env } = {}) {
    const cfg = validateExpenseGrpcConfig(env);
    const server = createExpenseGrpcServer({ expenseService, keys: cfg.keys });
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
