export const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CURRENCY_REGEX = /^[A-Z]{3}$/;
export const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const EXPENSE_CATEGORIES = Object.freeze([
    "food",
    "travel",
    "stay",
    "shopping",
    "utilities",
    "entertainment",
    "health",
    "transport",
    "other"
]);

export const SPLIT_METHODS = Object.freeze([
    "equal",
    "exact",
    "percentage",
    "shares"
]);

export const SETTLEMENT_METHODS = Object.freeze([
    "manual",
    "cash",
    "upi_manual",
    "bank_transfer_manual"
]);

export const MAX_AMOUNT_MINOR = 99_999_999_999n; // ~999.9M INR in paise (safe in BIGINT and JS Number)
export const MAX_PARTICIPANTS = 100;
export const MAX_DESCRIPTION_LENGTH = 200;
export const MAX_NOTES_LENGTH = 500;
export const MAX_REASON_LENGTH = 300;
export const MAX_REFERENCE_LENGTH = 200;
export const MAX_PAGE_LIMIT = 100;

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
    if (!isValidUuid(value)) {
        throw new AppError(400, "INVALID_UUID", "Invalid UUID format");
    }
    return value.trim().toLowerCase();
}

export function normalizeCurrency(raw, fallback = "INR") {
    const val = raw === undefined || raw === null || raw === "" ? fallback : raw;
    if (typeof val !== "string") {
        throw new AppError(400, "INVALID_CURRENCY", "Currency must be a 3-letter ISO code");
    }
    const upper = val.trim().toUpperCase();
    if (!CURRENCY_REGEX.test(upper)) {
        throw new AppError(400, "INVALID_CURRENCY", "Currency must be a 3-letter uppercase ISO code");
    }
    return upper;
}

export function normalizeDate(raw) {
    if (typeof raw !== "string" || !DATE_REGEX.test(raw.trim())) {
        throw new AppError(400, "INVALID_DATE", "Date must use YYYY-MM-DD format");
    }
    const s = raw.trim();
    const parsed = new Date(`${s}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== s) {
        throw new AppError(400, "INVALID_DATE", "Date is not a valid calendar date");
    }
    return s;
}

export function parsePositiveMinor(raw, fieldName = "amountMinor") {
    let val;
    if (typeof raw === "bigint") {
        val = raw;
    } else if (typeof raw === "number") {
        if (!Number.isSafeInteger(raw)) {
            throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be an integer minor unit (paise)`);
        }
        val = BigInt(raw);
    } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
        val = BigInt(raw.trim());
    } else {
        throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be a positive integer minor unit`);
    }
    if (val <= 0n || val > MAX_AMOUNT_MINOR) {
        throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be between 1 and ${MAX_AMOUNT_MINOR.toString()}`);
    }
    return val;
}

export function parseNonNegativeMinor(raw, fieldName = "shareMinor") {
    let val;
    if (typeof raw === "bigint") {
        val = raw;
    } else if (typeof raw === "number") {
        if (!Number.isSafeInteger(raw)) {
            throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be an integer minor unit`);
        }
        val = BigInt(raw);
    } else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
        val = BigInt(raw.trim());
    } else {
        throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be a non-negative integer minor unit`);
    }
    if (val < 0n || val > MAX_AMOUNT_MINOR) {
        throw new AppError(400, "INVALID_AMOUNT", `${fieldName} out of range`);
    }
    return val;
}

export function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function sanitizeText(raw, { maxLen, minLen = 0, fieldName = "field", required = false } = {}) {
    if (raw === undefined || raw === null || raw === "") {
        if (required) {
            throw new AppError(400, "VALIDATION_ERROR", `${fieldName} is required`);
        }
        return null;
    }
    if (typeof raw !== "string") {
        throw new AppError(400, "VALIDATION_ERROR", `${fieldName} must be a string`);
    }
    const trimmed = raw.trim();
    if (trimmed.length < minLen) {
        throw new AppError(400, "VALIDATION_ERROR", `${fieldName} must be at least ${minLen} characters`);
    }
    if (trimmed.length > maxLen) {
        throw new AppError(400, "VALIDATION_ERROR", `${fieldName} cannot exceed ${maxLen} characters`);
    }
    return trimmed;
}
