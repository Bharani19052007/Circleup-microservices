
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

const authenticateGroupService = (call) => {
    const serviceName = getMetadataValue(call, "x-service-name");
    const receivedKey = getMetadataValue(call, "x-service-key");
    const expectedKey = process.env.GROUP_TO_AUTH_GRPC_KEY;

    if (serviceName !== "group-service") {
        return false;
    }

    return verifyServiceKey(receivedKey, expectedKey);
};

const withGroupServiceAuth = (handler) => {
    return (call, callback) => {
        const authenticated = authenticateGroupService(call);

        if (!authenticated) {
            callback({
                code: grpc.status.UNAUTHENTICATED,
                message: "Invalid service credentials"
            });

            return;
        }

        handler(call, callback);
    };
};

export { withGroupServiceAuth };
