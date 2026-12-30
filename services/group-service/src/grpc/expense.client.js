import { fileURLToPath } from "node:url";
import * as grpc from "@grpc/grpc-js";
import { assertDistinctHexKey } from "./grpc.keys.js";
import {
    AppError, createTlsClientConfig, loadProtoFile, isValidUuid, mapGrpcErrorToAppError
} from "../utils/grpcUtils.js";

const proto = loadProtoFile(fileURLToPath(new URL("./expense.proto", import.meta.url)));
let client;
let signature;

export function closeExpenseClient() {
    client?.close();
    client = null;
}

async function readExpense(method, request, { requestId } = {}) {
    const key = assertDistinctHexKey("GROUP_TO_EXPENSE_GRPC_KEY",
        process.env.GROUP_TO_EXPENSE_GRPC_KEY?.trim(), { required: true });
    const config = createTlsClientConfig({
        host: process.env.EXPENSE_GRPC_HOST || "expense-service",
        port: process.env.EXPENSE_GRPC_PORT || "50056",
        caPathRaw: process.env.EXPENSE_GRPC_CA_PATH,
        baseDir: fileURLToPath(new URL("../../", import.meta.url)),
        tlsServerName: process.env.EXPENSE_GRPC_TLS_SERVER_NAME,
        nodeEnv: process.env.NODE_ENV,
        errorCode: "EXPENSE_CONFIG_ERROR"
    });
    if (!client || signature !== config.signature) {
        closeExpenseClient();
        client = new proto.circleup.expense.v1.ExpenseService(config.address, config.credentials, config.clientOptions);
        signature = config.signature;
    }
    const metadata = new grpc.Metadata();
    metadata.set("x-service-name", "group-service");
    metadata.set("x-service-key", key);
    if (isValidUuid(requestId)) metadata.set("x-request-id", requestId);
    return new Promise((resolve, reject) => {
        client[method](request, metadata, { deadline: Date.now() + 5000 }, (error, result) => {
            if (error) reject(mapGrpcErrorToAppError("Expense", "EXPENSE", error));
            else resolve(result);
        });
    });
}

export async function getGroupExpenseSummary(groupId, currency = "INR", options) {
    if (!isValidUuid(groupId) || !/^[A-Z]{3}$/.test(currency)) {
        throw new AppError(400, "INVALID_ARGUMENT", "Invalid group or currency");
    }
    return readExpense("GetGroupExpenseSummary", { group_id: groupId, currency }, options);
}

export async function checkUserHasUnsettledBalance(userId, groupId = null, options) {
    if (!isValidUuid(userId) || (groupId !== null && !isValidUuid(groupId))) {
        throw new AppError(400, "INVALID_ARGUMENT", "Invalid user or group");
    }
    const request = { user_id: userId };
    if (groupId) request.group_id = groupId;
    return readExpense("CheckUserHasUnsettledBalance", request, options);
}
