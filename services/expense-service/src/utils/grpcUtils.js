import crypto from "node:crypto";
import { isValidUuid } from "./errors.js";

export const HEX64_REGEX = /^[a-fA-F0-9]{64}$/;

export function isValidServiceKey(value) {
    return typeof value === "string" && HEX64_REGEX.test(value.trim());
}

export function timingSafeHexEquals(a, b) {
    if (!isValidServiceKey(a) || !isValidServiceKey(b)) return false;
    const bufA = Buffer.from(a.trim().toLowerCase(), "hex");
    const bufB = Buffer.from(b.trim().toLowerCase(), "hex");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

export function extractSingleMetadataValue(metadata, key) {
    if (!metadata || typeof metadata.get !== "function") return null;
    const values = metadata.get(key);
    if (!Array.isArray(values) || values.length !== 1) return null;
    const v = values[0];
    if (typeof v !== "string" || !v.trim()) return null;
    return v.trim();
}

export function buildServiceMetadata({ serviceName, serviceKey, bearerToken = null, requestId = null }) {
    if (!serviceName || !isValidServiceKey(serviceKey)) {
        throw new Error(`Invalid gRPC credentials for ${serviceName || "service"}`);
    }
    const entries = [
        ["x-service-name", serviceName],
        ["x-service-key", serviceKey.trim().toLowerCase()]
    ];
    if (bearerToken) {
        entries.push(["authorization", `Bearer ${bearerToken}`]);
    }
    if (requestId && isValidUuid(requestId)) {
        entries.push(["x-request-id", requestId]);
    }
    return entries;
}

export function validatePeerConfig(env) {
    const keys = new Set();
    for (const name of ["AUTH_TO_EXPENSE", "GROUP_TO_EXPENSE", "PAYMENT_TO_EXPENSE", "EXPENSE_TO_AUTH", "EXPENSE_TO_MEDIA", "EXPENSE_TO_GROUP"]) {
        const value = env[name + "_GRPC_KEY"]?.trim();
        if (!value) continue;
        if (!isValidServiceKey(value) || keys.has(value.toLowerCase())) {
            throw new Error("Expense directional keys must be distinct 64-hex values");
        }
        keys.add(value.toLowerCase());
    }
    for (const peer of ["GROUP", "AUTH", "MEDIA"]) {
        if (env[peer + "_GRPC_TLS_SERVER_NAME"]?.trim() && !["test", "development"].includes(env.NODE_ENV)) {
            throw new Error("TLS server name overrides are restricted to local tests and development");
        }
    }
}
