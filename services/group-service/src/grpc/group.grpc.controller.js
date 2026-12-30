import { randomUUID } from "node:crypto";
import * as groupGrpcService from "./group.grpc.service.js";
import { getActiveLifecycleHandler, LifecycleError } from "../calls/lifecycle.js";
import { grpc } from "./grpc.config.js";
import { logGrpcServerEvent } from "../utils/grpcUtils.js";

function handleGrpcError(error, callback, meta) {
    const allowedCodes = [
        grpc.status.INVALID_ARGUMENT,
        grpc.status.NOT_FOUND,
        grpc.status.PERMISSION_DENIED,
        grpc.status.UNAUTHENTICATED,
        grpc.status.UNIMPLEMENTED,
        grpc.status.UNAVAILABLE
    ];

    if (error instanceof LifecycleError) {
        const mapped = {
            INVALID_ARGUMENT: grpc.status.INVALID_ARGUMENT,
            UNAUTHENTICATED: grpc.status.UNAUTHENTICATED,
            PERMISSION_DENIED: grpc.status.PERMISSION_DENIED,
            UNAVAILABLE: grpc.status.UNAVAILABLE
        }[error.code] ?? grpc.status.INTERNAL;
        logGrpcServerEvent({ ...meta, grpcStatus: mapped });
        return callback({
            code: mapped,
            details: mapped === grpc.status.INTERNAL ? "Internal server error" : error.message
        });
    }

    if (allowedCodes.includes(error?.code)) {
        logGrpcServerEvent({ ...meta, grpcStatus: error.code });
        return callback({
            code: error.code,
            details: error.message
        });
    }

    console.error("Group gRPC error", {
        name: error?.name,
        code: error?.code
    });

    logGrpcServerEvent({ ...meta, grpcStatus: grpc.status.INTERNAL });

    return callback({
        code: grpc.status.INTERNAL,
        details: "Internal server error"
    });
}

export function createGroupHandlers(authenticateCall, deps = {}) {
    if (typeof authenticateCall !== "function") {
        throw new Error("gRPC authentication function is required");
    }

    const svc = {
        checkGroupExists: deps.checkGroupExists ?? groupGrpcService.checkGroupExists,
        checkGroupMemberships: deps.checkGroupMemberships ?? groupGrpcService.checkGroupMemberships,
        checkMembership: deps.checkMembership ?? groupGrpcService.checkMembership,
        checkGroupPermission: deps.checkGroupPermission ?? groupGrpcService.checkGroupPermission,
        getStorageLimit: deps.getStorageLimit ?? groupGrpcService.getStorageLimit,
        checkFeatureEnabled: deps.checkFeatureEnabled ?? groupGrpcService.checkFeatureEnabled,
        getGroupRules: deps.getGroupRules ?? groupGrpcService.getGroupRules,
        notifyAccountLifecycle: deps.notifyAccountLifecycle ?? (async (payload) => {
            const active = getActiveLifecycleHandler();
            if (!active) {
                const err = new Error("Account lifecycle handler unavailable");
                err.code = grpc.status.UNAVAILABLE;
                throw err;
            }
            return active.handleEvent(payload);
        })
    };

    function handleRequest(methodName, handler, requireUser = true) {
        return async (call, callback) => {
            const startedAt = Date.now();
            const callerValues = call?.metadata?.get?.("x-service-name");
            const callerService =
                Array.isArray(callerValues) && callerValues.length === 1 && typeof callerValues[0] === "string"
                    ? callerValues[0].trim()
                    : "unknown";
            const reqValues = call?.metadata?.get?.("x-request-id");
            const initialRequestId =
                Array.isArray(reqValues) && reqValues.length === 1 && typeof reqValues[0] === "string"
                    ? reqValues[0].trim()
                    : randomUUID();

            const logMeta = {
                service: "group-service",
                callerService,
                rpcMethod: call?.getPath?.() || methodName,
                requestId: initialRequestId,
                startedAt
            };

            try {
                if (call.cancelled) return;

                const identity = await authenticateCall(call, requireUser);
                logMeta.requestId = identity?.requestId || logMeta.requestId;

                if (call.cancelled) return;

                if (!identity?.service) {
                    logGrpcServerEvent({ ...logMeta, grpcStatus: grpc.status.UNAUTHENTICATED });
                    return callback({
                        code: grpc.status.UNAUTHENTICATED,
                        details: "Service authentication required"
                    });
                }

                logMeta.callerService = identity.service;
                const request = call.request ?? {};

                if (requireUser) {
                    if (!identity.userId) {
                        logGrpcServerEvent({ ...logMeta, grpcStatus: grpc.status.UNAUTHENTICATED });
                        return callback({
                            code: grpc.status.UNAUTHENTICATED,
                            details: "User authentication required"
                        });
                    }

                    if (request.user_id !== identity.userId) {
                        logGrpcServerEvent({ ...logMeta, grpcStatus: grpc.status.PERMISSION_DENIED });
                        return callback({
                            code: grpc.status.PERMISSION_DENIED,
                            details: "User identity mismatch"
                        });
                    }
                }

                const result = await handler(request, identity);
                if (call.cancelled) return;
                logGrpcServerEvent({ ...logMeta, grpcStatus: grpc.status.OK });
                return callback(null, result);
            } catch (error) {
                if (call.cancelled) return;
                return handleGrpcError(error, callback, logMeta);
            }
        };
    }

    const CheckGroupExists = handleRequest(
        "CheckGroupExists",
        async (request) => svc.checkGroupExists(request.group_id),
        false
    );

    const CheckMembership = handleRequest(
        "CheckMembership",
        async (request, identity) => svc.checkMembership(request.group_id, identity.userId)
    );

    const CheckGroupPermission = handleRequest(
        "CheckGroupPermission",
        async (request, identity) => svc.checkGroupPermission(
            request.group_id,
            identity.userId,
            request.permission
        )
    );

    const GetStorageLimit = handleRequest(
        "GetStorageLimit",
        async (request, identity) => svc.getStorageLimit(request.group_id, identity.userId)
    );

    const CheckFeatureEnabled = handleRequest(
        "CheckFeatureEnabled",
        async (request, identity) => svc.checkFeatureEnabled(
            request.group_id,
            identity.userId,
            request.feature
        )
    );

    const GetGroupRules = handleRequest(
        "GetGroupRules",
        async (request, identity) => svc.getGroupRules(request.group_id, identity.userId)
    );

    const NotifyAccountLifecycle = handleRequest(
        "NotifyAccountLifecycle",
        async (request) => svc.notifyAccountLifecycle(request),
        false
    );

    return {
        CheckGroupExists,
        CheckGroupMemberships: handleRequest("CheckGroupMemberships", (request, identity) =>
            svc.checkGroupMemberships(request.group_id, identity.userId, request.member_ids)),
        CheckMembership,
        CheckGroupPermission,
        GetStorageLimit,
        CheckFeatureEnabled,
        GetGroupRules,
        NotifyAccountLifecycle
    };
}
