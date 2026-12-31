import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { isValidServiceKey } from "../utils/grpcUtils.js";
import { AppError } from "../utils/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../proto/expense.proto");

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true, longs: String, enums: String, defaults: true, oneofs: true
});
const expenseProto = grpc.loadPackageDefinition(packageDef).circleup.expense.v1;

/**
 * Outbound client to Expense Service (Port 50056, PAYMENT_TO_EXPENSE_GRPC_KEY).
 *
 * NOTE: Currently deployed Expense proto (Phase 11) exposes GetGroupExpenseSummary,
 * CheckUserHasUnsettledBalance, and NotifyAccountLifecycle.
 * Phase 12.2 cutover must add `ConfirmVerifiedPaymentSettlement` + `PAYMENT_TO_EXPENSE_GRPC_KEY`
 * to Expense Service's allowlist before live automated settlement confirmation is enabled.
 */
export function createExpenseGrpcClient(env = process.env) {
    const host = env.EXPENSE_GRPC_HOST?.trim();
    const port = Number(env.EXPENSE_GRPC_PORT || 50056);
    const caPath = env.EXPENSE_GRPC_CA_PATH?.trim();
    const serviceKey = env.PAYMENT_TO_EXPENSE_GRPC_KEY?.trim();
    const serverName = env.EXPENSE_GRPC_TLS_SERVER_NAME?.trim();

    if (!host || !caPath || !fs.existsSync(caPath) || !isValidServiceKey(serviceKey)) {
        return null;
    }

    const creds = grpc.credentials.createSsl(fs.readFileSync(caPath));
    const opts = serverName ? { "grpc.ssl_target_name_override": serverName } : undefined;
    const client = new expenseProto.ExpenseService(`${host}:${port}`, creds, opts);

    function makeMetadata(requestId) {
        const md = new grpc.Metadata();
        md.set("x-service-name", "payment-service");
        md.set("x-service-key", serviceKey);
        if (requestId) md.set("x-request-id", String(requestId));
        return md;
    }

    return {
        getGroupExpenseSummary({ groupId, currency = "INR", requestId = null, timeoutMs = 5000 }) {
            return new Promise((resolve, reject) => {
                client.GetGroupExpenseSummary(
                    { group_id: groupId, currency },
                    makeMetadata(requestId),
                    { deadline: new Date(Date.now() + timeoutMs) },
                    (err, res) => {
                        if (err) return reject(new AppError(503, "EXPENSE_UNAVAILABLE", "Expense summary check failed"));
                        resolve(res);
                    }
                );
            });
        },
        /**
         * Proposed Phase 12.2 idempotent RPC contract.
         * Fails closed until Expense Service deploys ConfirmVerifiedPaymentSettlement.
         */
        async confirmVerifiedPaymentSettlement(payload) {
            if (typeof client.ConfirmVerifiedPaymentSettlement !== "function") {
                throw new AppError(
                    503,
                    "EXPENSE_SETTLEMENT_RPC_PENDING",
                    "Expense ConfirmVerifiedPaymentSettlement RPC is pending Phase 12.2 deployment"
                );
            }
            return new Promise((resolve, reject) => {
                client.ConfirmVerifiedPaymentSettlement(
                    {
                        payment_transaction_id: payload.paymentTransactionId,
                        group_id: payload.groupId,
                        expense_settlement_id: payload.expenseSettlementId || "",
                        payer_user_id: payload.payerUserId,
                        recipient_user_id: payload.recipientUserId,
                        amount_minor: String(payload.amountMinor),
                        currency: payload.currency,
                        provider: payload.provider,
                        provider_transaction_id: payload.providerTransactionId,
                        sandbox_mode: Boolean(payload.sandboxMode),
                        verification_source: payload.verificationSource || (payload.sandboxMode ? "mock_sandbox" : "verified_provider")
                    },
                    makeMetadata(payload.requestId || null),
                    { deadline: new Date(Date.now() + 5000) },
                    (err, res) => {
                        if (err) return reject(new AppError(503, "EXPENSE_SYNC_FAILED", "Expense settlement confirmation failed"));
                        resolve(res);
                    }
                );
            });
        },
        async recordPaymentRefundCompensation(payload) {
            if (typeof client.RecordPaymentRefundCompensation !== "function") {
                throw new AppError(
                    503,
                    "EXPENSE_REFUND_RPC_PENDING",
                    "Expense RecordPaymentRefundCompensation RPC is pending Phase 12.2 deployment"
                );
            }
            return new Promise((resolve, reject) => {
                client.RecordPaymentRefundCompensation(
                    {
                        refund_id: payload.refundId,
                        payment_transaction_id: payload.paymentTransactionId,
                        group_id: payload.groupId,
                        expense_settlement_id: payload.expenseSettlementId,
                        amount_minor: String(payload.amountMinor),
                        currency: payload.currency,
                        provider: payload.provider,
                        provider_refund_id: payload.providerRefundId,
                        reason: payload.reason || "",
                        sandbox_mode: Boolean(payload.sandboxMode)
                    },
                    makeMetadata(payload.requestId || null),
                    { deadline: new Date(Date.now() + 5000) },
                    (err, res) => {
                        if (err) return reject(new AppError(503, "EXPENSE_REFUND_SYNC_FAILED", "Expense refund compensation failed"));
                        resolve(res);
                    }
                );
            });
        },
        close() {
            client.close();
        }
    };
}
