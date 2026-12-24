const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export { AppError, isValidUuid };
