import { timingSafeEqual } from "node:crypto";

const HEX_KEY_REGEX = /^[a-fA-F0-9]{64}$/;

export const DIRECTIONAL_KEY_NAMES = Object.freeze([
    "NOTIFICATION_TO_GROUP_GRPC_KEY",
    "GROUP_TO_NOTIFICATION_GRPC_KEY",
    "MEDIA_SERVICE_GRPC_KEY",
    "LOCATION_SERVICE_GRPC_KEY",
    "AUTH_TO_GROUP_GRPC_KEY",
    "MESSAGING_TO_GROUP_GRPC_KEY",
    "GROUP_TO_LOCATION_GRPC_KEY",
    "GROUP_TO_AUTH_GRPC_KEY",
    "GROUP_TO_MEDIA_GRPC_KEY",
    "EXPENSE_TO_GROUP_GRPC_KEY",
    "GROUP_TO_EXPENSE_GRPC_KEY",
    "PAYMENT_TO_GROUP_GRPC_KEY",
    "GROUP_TO_PAYMENT_GRPC_KEY"
]);

export const DEPRECATED_AUTH_KEY_ALIAS = "AUTH_SERVICE_GRPC_KEY";

const ALL_KEY_NAMES = Object.freeze([
    ...DIRECTIONAL_KEY_NAMES,
    DEPRECATED_AUTH_KEY_ALIAS
]);

function sameLogicalCredential(first, second) {
    if (first === second) {
        return true;
    }

    const pair = new Set([first, second]);
    return pair.has("AUTH_TO_GROUP_GRPC_KEY") && pair.has(DEPRECATED_AUTH_KEY_ALIAS);
}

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

export function resolveAuthToGroupKey(env = process.env) {
    const primary = env.AUTH_TO_GROUP_GRPC_KEY;
    const alias = env[DEPRECATED_AUTH_KEY_ALIAS];

    if (primary === undefined && alias === undefined) {
        return { value: undefined, source: null, deprecated: false };
    }

    if (primary !== undefined && alias !== undefined) {
        if (!isValidHexKey(primary) || !isValidHexKey(alias)) {
            throw new Error("AUTH_TO_GROUP_GRPC_KEY must be a distinct 64-character hex key");
        }

        if (!verifyHexKey(primary, alias)) {
            throw new Error(
                "AUTH_TO_GROUP_GRPC_KEY and deprecated alias AUTH_SERVICE_GRPC_KEY conflict"
            );
        }

        return { value: primary, source: "AUTH_TO_GROUP_GRPC_KEY", deprecated: false };
    }

    if (primary !== undefined) {
        return { value: primary, source: "AUTH_TO_GROUP_GRPC_KEY", deprecated: false };
    }

    return { value: alias, source: DEPRECATED_AUTH_KEY_ALIAS, deprecated: true };
}

export function findReusedKeyName(name, value, env = process.env) {
    if (!isValidHexKey(value)) {
        return null;
    }

    for (const other of ALL_KEY_NAMES) {
        if (!sameLogicalCredential(name, other) && verifyHexKey(value, env[other])) {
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
