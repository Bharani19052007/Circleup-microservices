import crypto from "node:crypto";
import fs from "node:fs";

const HEX64_RE = /^[0-9a-f]{64}$/i;

export function isValidServiceKey(value) {
    return typeof value === "string" && HEX64_RE.test(value.trim());
}

export function timingSafeHexEquals(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const normA = a.trim().toLowerCase();
    const normB = b.trim().toLowerCase();
    if (normA.length !== normB.length || !HEX64_RE.test(normA)) return false;
    return crypto.timingSafeEqual(Buffer.from(normA, "hex"), Buffer.from(normB, "hex"));
}

export function extractSingleMetadataValue(metadata, key) {
    if (!metadata || typeof metadata.get !== "function") return null;
    const values = metadata.get(key);
    if (!Array.isArray(values) || values.length !== 1) return null;
    const val = values[0];
    return typeof val === "string" && val.trim() ? val.trim() : null;
}

export function validatePeerConfig(env = process.env) {
    const requiredKeys = [
        "PAYMENT_TO_AUTH_GRPC_KEY",
        "PAYMENT_TO_GROUP_GRPC_KEY",
        "PAYMENT_TO_EXPENSE_GRPC_KEY"
    ];
    const seen = new Set();
    for (const k of requiredKeys) {
        const val = env[k]?.trim();
        if (!isValidServiceKey(val)) {
            throw new Error(`${k} must be a 64-character hexadecimal string`);
        }
        const norm = val.toLowerCase();
        if (seen.has(norm)) {
            throw new Error(`Duplicate directional gRPC key detected for ${k}`);
        }
        seen.add(norm);
    }

    for (const caKey of ["AUTH_GRPC_CA_PATH", "GROUP_GRPC_CA_PATH", "EXPENSE_GRPC_CA_PATH"]) {
        const p = env[caKey]?.trim();
        if (!p || !fs.existsSync(p)) {
            throw new Error(`${caKey} is missing or unreadable`);
        }
    }
}
