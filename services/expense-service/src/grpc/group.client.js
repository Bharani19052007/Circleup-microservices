import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { buildServiceMetadata, isValidServiceKey } from "../utils/grpcUtils.js";
import { AppError, isValidUuid } from "../utils/errors.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../proto/group.proto");

const packageDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});
const groupProto = grpc.loadPackageDefinition(packageDef).circleup.group.v1;

let cachedClient = null;

export function createGroupGrpcClient(env = process.env) {
    const host = env.GROUP_GRPC_HOST?.trim();
    const port = Number(env.GROUP_GRPC_PORT || 50052);
    const caPath = env.GROUP_GRPC_CA_PATH?.trim();
    const serviceKey = env.EXPENSE_TO_GROUP_GRPC_KEY?.trim();
    const serverName = env.GROUP_GRPC_TLS_SERVER_NAME?.trim();

    if (!host || !caPath || !fs.existsSync(caPath) || !isValidServiceKey(serviceKey)) {
        return null;
    }

    const creds = grpc.credentials.createSsl(fs.readFileSync(caPath));
    const opts = serverName ? { "grpc.ssl_target_name_override": serverName } : undefined;
    const client = new groupProto.GroupService(`${host}:${port}`, creds, opts);
    return { client, serviceKey };
}

function makeMetadata(serviceKey, { bearerToken, requestId }) {
    const metadata = new grpc.Metadata();
    for (const [k, v] of buildServiceMetadata({
        serviceName: "expense-service",
        serviceKey,
        bearerToken,
        requestId
    })) {
        metadata.set(k, v);
    }
    return metadata;
}

export async function checkMembership(groupId, userId, { bearerToken, requestId = null, timeoutMs = 5000, env = process.env, clientOverride = null } = {}) {
    if (!isValidUuid(groupId) || !isValidUuid(userId)) {
        throw new AppError(400, "INVALID_UUID", "Invalid group or user ID");
    }
    const bundle = clientOverride ?? (cachedClient ??= createGroupGrpcClient(env));
    if (!bundle) {
        throw new AppError(503, "GROUP_UNAVAILABLE", "Group gRPC client is not configured");
    }
    const metadata = makeMetadata(bundle.serviceKey, { bearerToken, requestId });

    return new Promise((resolve, reject) => {
        bundle.client.CheckMembership(
            { group_id: groupId, user_id: userId },
            metadata,
            { deadline: new Date(Date.now() + timeoutMs) },
            (err, res) => {
                if (err) {
                    return reject(new AppError(503, "GROUP_UNAVAILABLE", "Group membership check failed"));
                }
                resolve({
                    isMember: Boolean(res?.is_member),
                    role: res?.role || "",
                    membershipId: res?.membership_id || null
                });
            }
        );
    });
}

export async function checkFeatureEnabled(groupId, userId, feature, { bearerToken, requestId = null, timeoutMs = 5000, env = process.env, clientOverride = null } = {}) {
    if (!isValidUuid(groupId) || !isValidUuid(userId)) {
        throw new AppError(400, "INVALID_UUID", "Invalid group or user ID");
    }
    const bundle = clientOverride ?? (cachedClient ??= createGroupGrpcClient(env));
    if (!bundle) {
        throw new AppError(503, "GROUP_UNAVAILABLE", "Group gRPC client is not configured");
    }
    const metadata = makeMetadata(bundle.serviceKey, { bearerToken, requestId });

    return new Promise((resolve, reject) => {
        bundle.client.CheckFeatureEnabled(
            { group_id: groupId, user_id: userId, feature },
            metadata,
            { deadline: new Date(Date.now() + timeoutMs) },
            (err, res) => {
                if (err) {
                    return reject(new AppError(503, "GROUP_UNAVAILABLE", "Group feature check failed"));
                }
                resolve({ enabled: Boolean(res?.enabled) });
            }
        );
    });
}

export function closeGroupGrpcClient() {
    if (cachedClient?.client) {
        cachedClient.client.close();
        cachedClient = null;
    }
}

export async function checkGroupMemberships(groupId, userId, memberIds, { bearerToken, requestId = null, timeoutMs = 5000, env = process.env, clientOverride = null } = {}) {
    if (!isValidUuid(groupId) || !isValidUuid(userId)) {
        throw new AppError(400, "INVALID_UUID", "Invalid group or user ID");
    }
    if (!Array.isArray(memberIds) || !memberIds.length || memberIds.length > 100 || !memberIds.every(isValidUuid)) {
        throw new AppError(400, "INVALID_PARTICIPANT", "Expected 1-100 member UUIDs");
    }
    const bundle = clientOverride ?? (cachedClient ??= createGroupGrpcClient(env));
    if (!bundle) {
        throw new AppError(503, "GROUP_UNAVAILABLE", "Group gRPC client is not configured");
    }
    const metadata = makeMetadata(bundle.serviceKey, { bearerToken, requestId });

    return new Promise((resolve, reject) => {
        bundle.client.CheckGroupMemberships(
            { group_id: groupId, user_id: userId, member_ids: memberIds },
            metadata,
            { deadline: new Date(Date.now() + timeoutMs) },
            (err, res) => {
                if (err?.code === grpc.status.PERMISSION_DENIED) {
                    return reject(new AppError(403, "FORBIDDEN_GROUP_ACCESS", "Membership required"));
                }
                if (err) {
                    return reject(new AppError(503, "GROUP_UNAVAILABLE", "Group membership check failed"));
                }
                resolve((res?.results ?? []).filter(row => row.is_member === true).map(row => row.user_id));
            }
        );
    });
}

