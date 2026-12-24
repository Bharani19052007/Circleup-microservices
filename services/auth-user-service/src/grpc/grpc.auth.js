
import { timingSafeEqual } from "node:crypto";
import grpc from "@grpc/grpc-js";

const getMetadataValue = (call, key) => {
    const values = call.metadata.get(key);

    if (values.length !== 1 || typeof values[0] !== "string") {
        return null;
    }

    return values[0].trim();
};

const verifyServiceKey = (receivedKey, expectedKey) => {
    if (
        typeof receivedKey !== "string" ||
        typeof expectedKey !== "string" ||
        !/^[a-fA-F0-9]{64}$/.test(receivedKey) ||
        !/^[a-fA-F0-9]{64}$/.test(expectedKey)
    ) {
        return false;
    }

    const receivedBuffer = Buffer.from(receivedKey, "hex");
    const expectedBuffer = Buffer.from(expectedKey, "hex");

    return timingSafeEqual(receivedBuffer, expectedBuffer);
};

const authenticateService = (call, serviceName, envKey) => {
    const receivedServiceName = getMetadataValue(call, "x-service-name");
    const receivedKey = getMetadataValue(call, "x-service-key");
    const expectedKey = process.env[envKey];

    if (receivedServiceName !== serviceName) {
        return false;
    }

    return verifyServiceKey(receivedKey, expectedKey);
};

const createServiceAuthMiddleware = (serviceName, envKey) => {
    return (handler) => {
        return (call, callback) => {
            const authenticated = authenticateService(
                call,
                serviceName,
                envKey
            );

            if (!authenticated) {
                return callback({
                    code: grpc.status.UNAUTHENTICATED,
                    message: "Invalid service credentials"
                });
            }

            handler(call, callback);
        };
    };
};

const withGroupServiceAuth = createServiceAuthMiddleware(
    "group-service",
    "GROUP_TO_AUTH_GRPC_KEY"
);

const withMediaServiceAuth = createServiceAuthMiddleware(
    "media-service",
    "MEDIA_TO_AUTH_GRPC_KEY"
);

export {
    withGroupServiceAuth,
    withMediaServiceAuth
};
