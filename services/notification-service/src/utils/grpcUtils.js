import fs from "node:fs";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { AppError } from "./errors.js";

const HEX64 = /^[a-fA-F0-9]{64}$/;

export function isValidServiceKey(key) {
    return typeof key === "string" && HEX64.test(key.trim());
}

export function timingSafeHexEquals(a, b) {
    if (!isValidServiceKey(a) || !isValidServiceKey(b)) return false;
    return timingSafeEqual(Buffer.from(a.trim(), "hex"), Buffer.from(b.trim(), "hex"));
}

export function extractSingleMetadataValue(metadata, headerName) {
    const values = metadata?.get?.(headerName);
    if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== "string") {
        return null;
    }
    const trimmed = values[0].trim();
    return trimmed || null;
}

export function loadProtoFile(protoPath, opts = {}) {
    const def = protoLoader.loadSync(protoPath, {
        keepCase: true,
        longs: String,
        enums: String,
        defaults: true,
        oneofs: true,
        ...opts
    });
    return grpc.loadPackageDefinition(def);
}

export function createTlsClientConfig({ host, port, caPath, tlsServerName, baseDir, nodeEnv }) {
    const isProd = (nodeEnv || "").trim().toLowerCase() === "production";
    if (!host || !port) {
        throw new AppError(500, "GRPC_CONFIG_ERROR", "Missing gRPC peer host or port");
    }
    const resolvedCa = caPath ? (path.isAbsolute(caPath) ? caPath : path.resolve(baseDir || process.cwd(), caPath)) : null;
    if (!resolvedCa || !fs.existsSync(resolvedCa)) {
        throw new AppError(500, "GRPC_CONFIG_ERROR", "gRPC peer Root CA file is missing");
    }
    const serverName = (tlsServerName || "").trim();
    if (isProd && serverName && serverName !== host) {
        throw new AppError(500, "GRPC_CONFIG_ERROR", "TLS server name override is forbidden in production");
    }
    const credentials = grpc.credentials.createSsl(fs.readFileSync(resolvedCa));
    const clientOptions = serverName
        ? { "grpc.ssl_target_name_override": serverName, "grpc.default_authority": serverName }
        : {};
    return {
        address: `${host}:${port}`,
        credentials,
        clientOptions,
        signature: `${host}:${port}|${resolvedCa}|${serverName}`
    };
}

export function validateOutboundPeerKeys(env = process.env) {
    const outAuth = env.NOTIFICATION_TO_AUTH_GRPC_KEY?.trim();
    const outGroup = env.NOTIFICATION_TO_GROUP_GRPC_KEY?.trim();
    if (!isValidServiceKey(outAuth)) {
        throw new Error("NOTIFICATION_TO_AUTH_GRPC_KEY must be a 64-hex credential");
    }
    if (!isValidServiceKey(outGroup)) {
        throw new Error("NOTIFICATION_TO_GROUP_GRPC_KEY must be a 64-hex credential");
    }
    if (outAuth.toLowerCase() === outGroup.toLowerCase()) {
        throw new Error("NOTIFICATION_TO_AUTH_GRPC_KEY and NOTIFICATION_TO_GROUP_GRPC_KEY must be distinct");
    }
    return { outAuth, outGroup };
}

export const RETRYABLE_GRPC_CODES = new Set([
    grpc.status.UNAVAILABLE,
    grpc.status.DEADLINE_EXCEEDED
]);
