import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { isValidServiceKey } from "../utils/grpcUtils.js";
import { AppError, isValidUuid } from "../utils/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../proto/group.proto");

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true, longs: String, enums: String, defaults: true, oneofs: true
});
const groupProto = grpc.loadPackageDefinition(packageDef).circleup.group.v1;

export function createGroupGrpcClient(env = process.env) {
    const host = env.GROUP_GRPC_HOST?.trim();
    const port = Number(env.GROUP_GRPC_PORT || 50052);
    const caPath = env.GROUP_GRPC_CA_PATH?.trim();
    const serviceKey = env.PAYMENT_TO_GROUP_GRPC_KEY?.trim();
    const serverName = env.GROUP_GRPC_TLS_SERVER_NAME?.trim();

    if (!host || !caPath || !fs.existsSync(caPath) || !isValidServiceKey(serviceKey)) {
        return null;
    }

    const creds = grpc.credentials.createSsl(fs.readFileSync(caPath));
    const opts = serverName ? { "grpc.ssl_target_name_override": serverName } : undefined;
    const client = new groupProto.GroupService(`${host}:${port}`, creds, opts);

    function makeMetadata(token, requestId) {
        const md = new grpc.Metadata();
        md.set("x-service-name", "payment-service");
        md.set("x-service-key", serviceKey);
        if (token) md.set("authorization", `Bearer ${token}`);
        if (requestId) md.set("x-request-id", String(requestId));
        return md;
    }

    return {
        checkMembership({ groupId, userId, token, requestId = null, timeoutMs = 5000 }) {
            if (!isValidUuid(groupId) || !isValidUuid(userId)) {
                return Promise.reject(new AppError(400, "INVALID_UUID", "Invalid group or user ID"));
            }
            return new Promise((resolve, reject) => {
                client.CheckMembership(
                    { group_id: groupId, user_id: userId },
                    makeMetadata(token, requestId),
                    { deadline: new Date(Date.now() + timeoutMs) },
                    (err, res) => {
                        if (err) return reject(new AppError(503, "GROUP_UNAVAILABLE", "Group membership check failed"));
                        resolve({
                            is_member: Boolean(res?.is_member),
                            role: res?.role || "",
                            membership_id: res?.membership_id || null
                        });
                    }
                );
            });
        },
        checkFeatureEnabled({ groupId, userId, feature, token, requestId = null, timeoutMs = 5000 }) {
            if (!isValidUuid(groupId) || !isValidUuid(userId)) {
                return Promise.reject(new AppError(400, "INVALID_UUID", "Invalid group or user ID"));
            }
            return new Promise((resolve, reject) => {
                client.CheckFeatureEnabled(
                    { group_id: groupId, user_id: userId, feature },
                    makeMetadata(token, requestId),
                    { deadline: new Date(Date.now() + timeoutMs) },
                    (err, res) => {
                        if (err) return reject(new AppError(503, "GROUP_UNAVAILABLE", "Group feature check failed"));
                        resolve({ enabled: Boolean(res?.enabled) });
                    }
                );
            });
        },
        checkGroupMemberships({ groupId, userId, memberIds, token, requestId = null, timeoutMs = 5000 }) {
            if (!isValidUuid(groupId) || !isValidUuid(userId) || !Array.isArray(memberIds) || !memberIds.length || memberIds.length > 100 || !memberIds.every(isValidUuid)) {
                return Promise.reject(new AppError(400, "INVALID_PARTICIPANT", "Expected 1-100 valid member UUIDs"));
            }
            return new Promise((resolve, reject) => {
                client.CheckGroupMemberships(
                    { group_id: groupId, user_id: userId, member_ids: memberIds },
                    makeMetadata(token, requestId),
                    { deadline: new Date(Date.now() + timeoutMs) },
                    (err, res) => {
                        if (err?.code === grpc.status.PERMISSION_DENIED) {
                            return reject(new AppError(403, "FORBIDDEN_GROUP_ACCESS", "Membership required"));
                        }
                        if (err) return reject(new AppError(503, "GROUP_UNAVAILABLE", "Group membership batch check failed"));
                        const results = res?.results ?? [];
                        resolve({ memberships: results.map((r) => ({ user_id: r.user_id, is_member: Boolean(r.is_member), role: r.role || "" })) });
                    }
                );
            });
        },
        close() {
            client.close();
        }
    };
}
