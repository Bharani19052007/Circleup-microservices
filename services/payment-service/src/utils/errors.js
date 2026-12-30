const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCY_RE = /^[A-Z]{3}$/;
const ISO_4217_CURRENCIES = new Set(
    typeof Intl.supportedValuesOf === "function"
        ? Intl.supportedValuesOf("currency")
        : ["INR", "USD", "EUR", "GBP", "AUD", "CAD", "SGD", "JPY", "AED"]
);
const POSITIVE_INT_RE = /^[1-9]\d{0,17}$/;

export class AppError extends Error {
    constructor(statusCode, code, message, details = undefined) {
        super(message);
        this.name = "AppError";
        this.statusCode = statusCode;
        this.code = code;
        if (details !== undefined) this.details = details;
    }
}

export function isValidUuid(value) {
    return typeof value === "string" && UUID_RE.test(value.trim());
}

export function normalizeUuid(value, fieldName = "id") {
    if (!isValidUuid(value)) {
        throw new AppError(400, "INVALID_UUID", `${fieldName} must be a valid UUID`);
    }
    return value.trim().toLowerCase();
}

export function normalizeCurrency(value, fallback = "INR") {
    const raw = (value ?? fallback).toString().trim().toUpperCase();
    if (!CURRENCY_RE.test(raw) || !ISO_4217_CURRENCIES.has(raw)) {
        throw new AppError(400, "INVALID_CURRENCY", "currency must be a valid ISO-4217 3-letter code");
    }
    return raw;
}

export function parsePositiveMinor(value, fieldName = "amountMinor") {
    if (typeof value === "bigint") {
        if (value <= 0n || value > 9_000_000_000_000_000n) {
            throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be a positive integer in minor units`);
        }
        return value;
    }
    if (typeof value === "number") {
        if (!Number.isSafeInteger(value) || value <= 0) {
            throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be a positive integer in minor units`);
        }
        return BigInt(value);
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (!POSITIVE_INT_RE.test(trimmed)) {
            throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be a positive integer string in minor units`);
        }
        const parsed = BigInt(trimmed);
        if (parsed <= 0n || parsed > 9_000_000_000_000_000n) {
            throw new AppError(400, "INVALID_AMOUNT", `${fieldName} exceeds supported bounds`);
        }
        return parsed;
    }
    throw new AppError(400, "INVALID_AMOUNT", `${fieldName} must be a positive integer in minor units`);
}

export function sanitizeText(value, { maxLen = 200, required = false, fieldName = "text" } = {}) {
    if (value === null || value === undefined) {
        if (required) throw new AppError(400, "INVALID_INPUT", `${fieldName} is required`);
        return null;
    }
    if (typeof value !== "string") {
        throw new AppError(400, "INVALID_INPUT", `${fieldName} must be a string`);
    }
    const clean = value.trim();
    if (!clean) {
        if (required) throw new AppError(400, "INVALID_INPUT", `${fieldName} is required`);
        return null;
    }
    if (clean.length > maxLen) {
        throw new AppError(400, "INVALID_INPUT", `${fieldName} must be at most ${maxLen} characters`);
    }
    return clean;
}

export function parsePagination(query = {}) {
    const rawLimit = query.limit === undefined ? 25 : Number(query.limit);
    const rawOffset = query.offset === undefined ? 0 : Number(query.offset);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
        throw new AppError(400, "INVALID_PAGINATION", "limit must be an integer between 1 and 100");
    }
    if (!Number.isInteger(rawOffset) || rawOffset < 0) {
        throw new AppError(400, "INVALID_PAGINATION", "offset must be a non-negative integer");
    }
    return { limit: rawLimit, offset: rawOffset };
}
