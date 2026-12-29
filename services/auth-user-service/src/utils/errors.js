const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64_REGEX = /^[a-fA-F0-9]{64}$/;
const MAX_BATCH_SIZE = 100;

/**
 * Application error carrying a safe HTTP status code and machine-readable code.
 */
class AppError extends Error {
    constructor(statusCode, code, message, details = null) {
        super(message);
        this.name = "AppError";
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }
}

/**
 * Validate whether a value is a non-empty UUID string.
 */
const isValidUuid = (value) => {
    return typeof value === "string" && UUID_REGEX.test(value.trim());
};

/**
 * Trim and lowercase a validated UUID string.
 */
const normalizeUuid = (value) => {
    return value.trim().toLowerCase();
};

/**
 * Validate whether a value is a 64-character hex service key.
 */
const isValidHex64Key = (value) => {
    return typeof value === "string" && HEX64_REGEX.test(value.trim());
};

/**
 * Ensure all configured directional service keys in entries ([envName, value]) are distinct.
 * Never includes secret values in thrown error messages.
 */
const assertDistinctServiceKeys = (entries, createError = (msg) => new Error(msg)) => {
    const seen = new Map();

    for (const [envName, rawValue] of entries) {
        if (typeof rawValue !== "string" || !rawValue.trim()) {
            continue;
        }

        const normalized = rawValue.trim().toLowerCase();
        const existingName = seen.get(normalized);

        if (existingName) {
            throw createError(
                `Directional service keys ${existingName} and ${envName} must be distinct`
            );
        }

        seen.set(normalized, envName);
    }
};

export {
    AppError,
    MAX_BATCH_SIZE,
    isValidUuid,
    normalizeUuid,
    isValidHex64Key,
    assertDistinctServiceKeys
};
