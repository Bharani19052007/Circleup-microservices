export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const TIME_HHMM_REGEX = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
export const ALLOWED_CATEGORIES = new Set([
    "auth_security", "groups", "messaging", "calls", "expenses", "payments", "location", "events"
]);
export const ALLOWED_SOURCES = new Set([
    "auth-user-service", "group-service", "messaging-service",
    "expense-service", "payment-service", "location-service", "event-planning-service"
]);
export const MAX_RECIPIENTS_PER_EVENT = 200;
export const MAX_PAYLOAD_BYTES = 8192;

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

export function normalizeUuid(value, fieldName = "id") {
    if (!isValidUuid(value)) {
        throw new AppError(400, `INVALID_${fieldName.toUpperCase()}`, `Invalid ${fieldName}`);
    }
    return value.trim().toLowerCase();
}

export function isValidTimeZone(tz) {
    if (typeof tz !== "string" || tz.trim().length < 1 || tz.trim().length > 64) return false;
    try {
        Intl.DateTimeFormat(undefined, { timeZone: tz.trim() });
        return true;
    } catch {
        return false;
    }
}

export function isValidIsoTimestamp(value) {
    if (typeof value !== "string" || !value.trim()) return false;
    const ms = Date.parse(value);
    return Number.isFinite(ms);
}
