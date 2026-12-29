const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class AppError extends Error {
    constructor(statusCode, code, message, details = null) {
        super(message);
        this.name = "AppError";
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }
}

export function isValidUuid(value) {
    return typeof value === "string" && UUID_REGEX.test(value.trim());
}

export function normalizeUuid(value) {
    return value.trim().toLowerCase();
}

export function requireUuid(value, fieldName) {
    if (!isValidUuid(value)) {
        throw new AppError(400, "INVALID_ARGUMENT", `Valid ${fieldName} is required`);
    }
    return normalizeUuid(value);
}

/**
 * Compute canonical symmetric key for a 1:1 direct conversation so (A, B) === (B, A).
 */
export function buildDirectPairKey(userA, userB) {
    const a = requireUuid(userA, "userAId");
    const b = requireUuid(userB, "userBId");
    if (a === b) {
        throw new AppError(400, "INVALID_DIRECT_RECIPIENT", "Direct conversation requires two distinct users");
    }
    return a < b ? `${a}:${b}` : `${b}:${a}`;
}
