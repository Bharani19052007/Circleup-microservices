import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";

import * as mediaService from "../services/mediaService.js";
import {
    AppError,
    isValidUuid,
    normalizeUuid,
    loadProtoFile
} from "../utils/grpcUtils.js";
import {
    validateMediaAuthConfig,
    createMediaAuthMiddleware
} from "./grpc.auth.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "../..");
const PROTO_PATH = path.join(__dirname, "../proto/media.proto");

const grpcObject = loadProtoFile(PROTO_PATH);
const mediaProto = grpcObject.circleup?.media?.v1;

if (!mediaProto?.MediaService?.service) {
    throw new Error("MediaService definition not found in media.proto");
}

const handleMediaError = (methodName, error, callback) => {
    console.error(`${methodName} Error:`, error?.code || error?.name || "INTERNAL");

    if (error instanceof AppError) {
        if (error.statusCode === 400) {
            return callback({
                code: grpc.status.INVALID_ARGUMENT,
                message: error.message
            });
        }

        if (error.statusCode === 404) {
            return callback({
                code: grpc.status.NOT_FOUND,
                message: error.message
            });
        }
    }

    if (error?.code === "PGRST116") {
        return callback({
            code: grpc.status.NOT_FOUND,
            message: "Requested media resource was not found"
        });
    }

    if (error?.message === "Media not found in this group") {
        return callback({
            code: grpc.status.NOT_FOUND,
            message: error.message
        });
    }

    return callback({
        code: grpc.status.INTERNAL,
        message: "Media operation failed"
    });
};

const requireUuid = (value, fieldName) => {
    if (!isValidUuid(value)) {
        throw new AppError(400, "INVALID_ARGUMENT", `Valid ${fieldName} is required`);
    }

    return normalizeUuid(value);
};

const createMediaHandlers = (deps = {}) => {
    const svc = {
        getGroupStorageUsage: deps.getGroupStorageUsage ?? mediaService.getGroupStorageUsage,
        getGroupMediaCount: deps.getGroupMediaCount ?? mediaService.getGroupMediaCount,
        getMemberStorageUsage: deps.getMemberStorageUsage ?? mediaService.getMemberStorageUsage,
        getGroupMedia: deps.getGroupMedia ?? mediaService.getGroupMedia,
        deleteGroupMedia: deps.deleteGroupMedia ?? mediaService.deleteGroupMedia,
        getGroupProfileMedia: deps.getGroupProfileMedia ?? mediaService.getGroupProfileMedia,
        updateGroupProfileMedia: deps.updateGroupProfileMedia ?? mediaService.updateGroupProfileMedia,
        deleteGroupProfileMedia: deps.deleteGroupProfileMedia ?? mediaService.deleteGroupProfileMedia
    };

    const wrap = (methodName, fn) => async (call, callback) => {
        try {
            const result = await fn(call.request ?? {});
            return callback(null, result);
        } catch (error) {
            return handleMediaError(methodName, error, callback);
        }
    };

    return {
        GetGroupStorageUsage: wrap("GetGroupStorageUsage", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const usage = await svc.getGroupStorageUsage(groupId);
            return {
                group_id: usage.groupId,
                total_bytes: usage.totalBytes,
                total_kb: usage.totalKB,
                total_mb: usage.totalMB
            };
        }),

        GetGroupMediaCount: wrap("GetGroupMediaCount", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const count = await svc.getGroupMediaCount(groupId);
            return { count };
        }),

        GetGroupMediaSummary: wrap("GetGroupMediaSummary", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const [count, usage] = await Promise.all([
                svc.getGroupMediaCount(groupId),
                svc.getGroupStorageUsage(groupId)
            ]);
            return {
                group_id: groupId,
                media_count: count,
                total_bytes: usage.totalBytes
            };
        }),

        GetMemberStorageUsage: wrap("GetMemberStorageUsage", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const userId = requireUuid(req.user_id, "user_id");
            const usage = await svc.getMemberStorageUsage(groupId, userId);
            return {
                group_id: usage.groupId,
                user_id: usage.userId,
                total_bytes: usage.totalBytes
            };
        }),

        GetGroupMedia: wrap("GetGroupMedia", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const mediaList = await svc.getGroupMedia(groupId);
            return {
                media: mediaList.map((item) => ({
                    media_id: item.id,
                    file_name: item.file_name,
                    mime_type: item.mime_type,
                    file_url: item.imageUrl,
                    thumbnail_url: item.thumbnailUrl || "",
                    file_size: item.file_size,
                    uploaded_by: item.uploaded_by,
                    created_at: item.created_at
                }))
            };
        }),

        DeleteGroupMedia: wrap("DeleteGroupMedia", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const result = await svc.deleteGroupMedia(groupId);
            return {
                success: result.success,
                deleted_count: result.deletedCount
            };
        }),

        GetGroupProfileMedia: wrap("GetGroupProfileMedia", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const profileMedia = await svc.getGroupProfileMedia(groupId);
            if (!profileMedia) {
                return { media_id: "", file_url: "" };
            }
            return {
                media_id: profileMedia.mediaId,
                file_url: profileMedia.fileUrl
            };
        }),

        UpdateGroupProfileMedia: wrap("UpdateGroupProfileMedia", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const mediaId = requireUuid(req.media_id, "media_id");
            const result = await svc.updateGroupProfileMedia(groupId, mediaId);
            return {
                success: result.success,
                message: result.message
            };
        }),

        DeleteGroupProfileMedia: wrap("DeleteGroupProfileMedia", async (req) => {
            const groupId = requireUuid(req.group_id, "group_id");
            const result = await svc.deleteGroupProfileMedia(groupId);
            return {
                success: result.success,
                message: result.message
            };
        })
    };
};

const validateMediaGrpcConfig = (env = process.env) => {
    const host = (env.GRPC_HOST || "0.0.0.0").trim();
    const port = Number(env.GRPC_PORT ?? 50054);
    const tlsEnabled = env.GRPC_TLS_ENABLED !== "false";
    const minPort = ((env.NODE_ENV ?? process.env.NODE_ENV) || "").trim().toLowerCase() === "test" ? 0 : 1;

    if (!tlsEnabled) {
        throw new Error("GRPC_TLS_ENABLED cannot be disabled; Media gRPC requires TLS");
    }

    if (!Number.isInteger(port) || port < minPort || port > 65535) {
        throw new Error("Invalid GRPC_PORT configuration");
    }

    validateMediaAuthConfig(env);

    const rawCertPath = env.GRPC_TLS_CERT_PATH?.trim() || path.join(SERVICE_DIR, "certs/media.crt");
    const rawKeyPath = env.GRPC_TLS_KEY_PATH?.trim() || path.join(SERVICE_DIR, "certs/media.key");
    const certPath = path.isAbsolute(rawCertPath) ? rawCertPath : path.resolve(SERVICE_DIR, rawCertPath);
    const keyPath = path.isAbsolute(rawKeyPath) ? rawKeyPath : path.resolve(SERVICE_DIR, rawKeyPath);

    if (!fs.existsSync(certPath)) {
        throw new Error(`Media gRPC TLS certificate not found: ${certPath}`);
    }

    if (!fs.existsSync(keyPath)) {
        throw new Error(`Media gRPC TLS private key not found: ${keyPath}`);
    }

    return { host, port, certPath, keyPath };
};

const createMediaGrpcServer = (options = {}) => {
    const env = options.env ?? process.env;
    const rawHandlers = options.handlers ?? createMediaHandlers(options.deps);
    const authWrap = options.authMiddleware ?? createMediaAuthMiddleware(env);

    const authenticatedHandlers = {};
    for (const [name, fn] of Object.entries(rawHandlers)) {
        authenticatedHandlers[name] = authWrap(fn);
    }

    const server = new grpc.Server({
        "grpc.max_receive_message_length": 4 * 1024 * 1024,
        "grpc.max_send_message_length": 4 * 1024 * 1024
    });

    server.addService(mediaProto.MediaService.service, authenticatedHandlers);
    return server;
};

let defaultServer = null;

const startMediaGrpcServer = async (options = {}) => {
    const env = options.env ?? process.env;
    const { host, port, certPath, keyPath } = validateMediaGrpcConfig(env);
    const server = options.server ?? (defaultServer ??= createMediaGrpcServer({ env }));

    const credentials = grpc.ServerCredentials.createSsl(
        null,
        [
            {
                private_key: fs.readFileSync(keyPath),
                cert_chain: fs.readFileSync(certPath)
            }
        ],
        false
    );

    const boundPort = await new Promise((resolve, reject) => {
        server.bindAsync(
            `${host}:${port}`,
            credentials,
            (error, actualPort) => {
                if (error) {
                    return reject(error);
                }
                resolve(actualPort);
            }
        );
    });

    console.log(`Media gRPC TLS server running on ${host}:${boundPort}`);
    return { server, port: boundPort };
};

const stopMediaGrpcServer = (targetServer = defaultServer) => {
    if (!targetServer) {
        return Promise.resolve();
    }

    return new Promise((resolve) => {
        const timeout = setTimeout(() => {
            console.warn("Forcing Media gRPC server shutdown");
            targetServer.forceShutdown();
            if (targetServer === defaultServer) {
                defaultServer = null;
            }
            resolve();
        }, 10000);

        targetServer.tryShutdown(() => {
            clearTimeout(timeout);
            if (targetServer === defaultServer) {
                defaultServer = null;
            }
            console.log("Media gRPC server stopped");
            resolve();
        });
    });
};

export {
    mediaProto,
    createMediaHandlers,
    createMediaGrpcServer,
    validateMediaGrpcConfig,
    startMediaGrpcServer,
    stopMediaGrpcServer
};
