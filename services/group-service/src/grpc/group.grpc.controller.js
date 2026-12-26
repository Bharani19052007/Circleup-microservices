import * as groupGrpcService
    from "./group.grpc.service.js";

import { grpc } from "./grpc.config.js";


// ==========================================
// COMMON ERROR HANDLER
// ==========================================

function handleGrpcError(error, callback) {

    const allowedCodes = [
        grpc.status.INVALID_ARGUMENT,
        grpc.status.NOT_FOUND,
        grpc.status.PERMISSION_DENIED,
        grpc.status.UNAUTHENTICATED,
        grpc.status.UNIMPLEMENTED,
        grpc.status.UNAVAILABLE
    ];

    if (allowedCodes.includes(error?.code)) {

        return callback({
            code: error.code,
            details: error.message
        });
    }

    console.error("Group gRPC error", {
        name: error?.name,
        code: error?.code
    });

    return callback({
        code: grpc.status.INTERNAL,
        details: "Internal server error"
    });
}


// ==========================================
// CREATE AUTHENTICATED GRPC HANDLERS
// ==========================================

export function createGroupHandlers(authenticateCall) {

    if (typeof authenticateCall !== "function") {
        throw new Error(
            "gRPC authentication function is required"
        );
    }

    // Common request handler
    function handleRequest(handler, requireUser = true) {

        return async (call, callback) => {

            try {

                if (call.cancelled) return;

                // Verify calling service and user identity
                const identity = await authenticateCall(
                    call,
                    requireUser
                );

                if (call.cancelled) return;

                if (!identity?.service) {
                    return callback({
                        code: grpc.status.UNAUTHENTICATED,
                        details: "Service authentication required"
                    });
                }

                const request = call.request ?? {};

                // Prevent user identity impersonation
                if (requireUser) {

                    if (!identity.userId) {
                        return callback({
                            code: grpc.status.UNAUTHENTICATED,
                            details: "User authentication required"
                        });
                    }

                    if (request.user_id !== identity.userId) {
                        return callback({
                            code: grpc.status.PERMISSION_DENIED,
                            details: "User identity mismatch"
                        });
                    }
                }

                const result = await handler(
                    request,
                    identity
                );

                if (!call.cancelled) return callback(null, result);

            } catch (error) {

                if (!call.cancelled) return handleGrpcError(error, callback);
            }
        };
    }


    // ======================================
    // 1. CHECK GROUP EXISTS
    // ======================================

    const CheckGroupExists = handleRequest(
        async (request) => {

            return groupGrpcService.checkGroupExists(
                request.group_id
            );

        },
        false
    );


    // ======================================
    // 2. CHECK MEMBERSHIP
    // ======================================

    const CheckMembership = handleRequest(
        async (request, identity) => {

            return groupGrpcService.checkMembership(
                request.group_id,
                identity.userId
            );
        }
    );


    // ======================================
    // 3. CHECK GROUP PERMISSION
    // ======================================

    const CheckGroupPermission = handleRequest(
        async (request, identity) => {

            return groupGrpcService.checkGroupPermission(
                request.group_id,
                identity.userId,
                request.permission
            );
        }
    );


    // ======================================
    // 4. GET STORAGE LIMIT
    // ======================================

    const GetStorageLimit = handleRequest(
        async (request, identity) => {

            return groupGrpcService.getStorageLimit(
                request.group_id,
                identity.userId
            );
        }
    );


    // ======================================
    // 5. CHECK FEATURE ENABLED
    // ======================================

    const CheckFeatureEnabled = handleRequest(
        async (request, identity) => {

            return groupGrpcService.checkFeatureEnabled(
                request.group_id,
                identity.userId,
                request.feature
            );
        }
    );


    // ======================================
    // 6. GET GROUP RULES
    // ======================================

    const GetGroupRules = handleRequest(
        async (request, identity) => {

            return groupGrpcService.getGroupRules(
                request.group_id,
                identity.userId
            );
        }
    );


    // ======================================
    // EXPORT ALL GRPC HANDLERS
    // ======================================

    return {
        CheckGroupExists,
        CheckMembership,
        CheckGroupPermission,
        GetStorageLimit,
        CheckFeatureEnabled,
        GetGroupRules
    };
}