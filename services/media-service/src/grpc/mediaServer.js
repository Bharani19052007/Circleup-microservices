
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import path from "path";
import { fileURLToPath } from "url";

import {
    getGroupMediaCount,
    getGroupStorageUsage,
    getMemberStorageUsage,
    getGroupMedia,
    deleteGroupMedia,
    getGroupProfileMedia,
    updateGroupProfileMedia,
    deleteGroupProfileMedia
} from "../services/mediaService.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PROTO_PATH = path.join(
    __dirname,
    "../proto/media.proto"
);

// Load Media Service proto
const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true
});

const mediaProto = grpc.loadPackageDefinition(
    packageDefinition
).media;

const server = new grpc.Server();

// ==========================================
// MEDIA SERVICE gRPC METHODS
// ==========================================

server.addService(mediaProto.MediaService.service, {

    // 1. Get Group Storage Usage
    GetGroupStorageUsage: async (call, callback) => {
        try {
            const groupId = call.request.group_id;

            const usage = await getGroupStorageUsage(groupId);

            callback(null, {
                group_id: usage.groupId,
                total_bytes: usage.totalBytes,
                total_kb: usage.totalKB,
                total_mb: usage.totalMB
            });

        } catch (error) {
            console.error("GetGroupStorageUsage Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 2. Get Group Media Count
    GetGroupMediaCount: async (call, callback) => {
        try {
            const groupId = call.request.group_id;

            const count = await getGroupMediaCount(groupId);

            callback(null, {
                count: count
            });

        } catch (error) {
            console.error("GetGroupMediaCount Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 3. Get Group Media Summary
    GetGroupMediaSummary: async (call, callback) => {
        try {
            const groupId = call.request.group_id;

            const count = await getGroupMediaCount(groupId);
            const usage = await getGroupStorageUsage(groupId);

            callback(null, {
                group_id: groupId,
                media_count: count,
                total_bytes: usage.totalBytes
            });

        } catch (error) {
            console.error("GetGroupMediaSummary Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 4. Get Member Storage Usage
    GetMemberStorageUsage: async (call, callback) => {
        try {
            const groupId = call.request.group_id;
            const userId = call.request.user_id;

            const usage = await getMemberStorageUsage(
                groupId,
                userId
            );

            callback(null, {
                group_id: usage.groupId,
                user_id: usage.userId,
                total_bytes: usage.totalBytes
            });

        } catch (error) {
            console.error("GetMemberStorageUsage Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 5. Get Group Media
    GetGroupMedia: async (call, callback) => {
        try {
            const groupId = call.request.group_id;

            const mediaList = await getGroupMedia(groupId);

            const media = mediaList.map((item) => ({
                media_id: item.id,
                file_name: item.file_name,
                mime_type: item.mime_type,
                file_url: item.imageUrl,
                thumbnail_url: item.thumbnailUrl || "",
                file_size: item.file_size,
                uploaded_by: item.uploaded_by,
                created_at: item.created_at
            }));

            callback(null, {
                media: media
            });

        } catch (error) {
            console.error("GetGroupMedia Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 6. Delete Group Media
    DeleteGroupMedia: async (call, callback) => {
        try {
            const groupId = call.request.group_id;

            const result = await deleteGroupMedia(groupId);

            callback(null, {
                success: result.success,
                deleted_count: result.deletedCount
            });

        } catch (error) {
            console.error("DeleteGroupMedia Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 7. Get Group Profile Media
    GetGroupProfileMedia: async (call, callback) => {
        try {
            const groupId = call.request.group_id;

            const profileMedia = await getGroupProfileMedia(groupId);

            if (!profileMedia) {
                return callback(null, {
                    media_id: "",
                    file_url: ""
                });
            }

            callback(null, {
                media_id: profileMedia.mediaId,
                file_url: profileMedia.fileUrl
            });

        } catch (error) {
            console.error("GetGroupProfileMedia Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 8. Update Group Profile Media
    UpdateGroupProfileMedia: async (call, callback) => {
        try {
            const groupId = call.request.group_id;
            const mediaId = call.request.media_id;

            if (!groupId || !mediaId) {
                return callback({
                    code: grpc.status.INVALID_ARGUMENT,
                    message: "Group ID and Media ID are required"
                });
            }

            const result = await updateGroupProfileMedia(
                groupId,
                mediaId
            );

            callback(null, {
                success: result.success,
                message: result.message
            });

        } catch (error) {
            console.error("UpdateGroupProfileMedia Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    },


    // 9. Delete Group Profile Media
    DeleteGroupProfileMedia: async (call, callback) => {
        try {
            const groupId = call.request.group_id;

            if (!groupId) {
                return callback({
                    code: grpc.status.INVALID_ARGUMENT,
                    message: "Group ID is required"
                });
            }

            const result = await deleteGroupProfileMedia(groupId);

            callback(null, {
                success: result.success,
                message: result.message
            });

        } catch (error) {
            console.error("DeleteGroupProfileMedia Error:", error);

            callback({
                code: grpc.status.INTERNAL,
                message: error.message
            });
        }
    }

});


// ==========================================
// START MEDIA gRPC SERVER
// ==========================================

export const startMediaGrpcServer = () => {

    server.bindAsync(
        "0.0.0.0:50054",
        grpc.ServerCredentials.createInsecure(),
        (error, port) => {

            if (error) {
                console.error("gRPC Server Error:", error);
                return;
            }

            console.log(`Media gRPC Server running on port ${port}`);
        }
    );
};
