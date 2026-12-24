import { timingSafeEqual } from "node:crypto";

const HEX_KEY_REGEX = /^[a-fA-F0-9]{64}$/;

export const DIRECTIONAL_KEY_NAMES = Object.freeze([
    "MEDIA_SERVICE_GRPC_KEY",
    "LOCATION_SERVICE_GRPC_KEY",
    "AUTH_SERVICE_GRPC_KEY",
    "GROUP_TO_LOCATION_GRPC_KEY",
    "GROUP_TO_AUTH_GRPC_KEY",
    "GROUP_TO_MEDIA_GRPC_KEY"
]);

export function isValidHexKey(value) {
    return typeof value === "string" && HEX_KEY_REGEX.test(value);
}

export function verifyHexKey(receivedKey, expectedKey) {
    if (!isValidHexKey(receivedKey) || !isValidHexKey(expectedKey)) {
        return false;
    }

    return timingSafeEqual(
        Buffer.from(receivedKey, "hex"),
        Buffer.from(expectedKey, "hex")
    );
}

export function findReusedKeyName(name, value, env = process.env) {
    if (!isValidHexKey(value)) {
        return null;
    }

    for (const other of DIRECTIONAL_KEY_NAMES) {
        if (other !== name && verifyHexKey(value, env[other])) {
            return other;
        }
    }

    return null;
}

export function assertDistinctHexKey(
    name,
    value,
    { required = false, env = process.env } = {}
) {
    if (value === undefined) {
        if (required) {
            throw new Error(`${name} must be a distinct 64-character hex key`);
        }

        return null;
    }

    if (!isValidHexKey(value) || findReusedKeyName(name, value, env) !== null) {
        throw new Error(`${name} must be a distinct 64-character hex key`);
    }

    return value;
}
