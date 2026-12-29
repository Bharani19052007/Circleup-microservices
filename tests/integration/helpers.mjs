import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, "../..");

export const PROBE_UUID = "00000000-0000-4000-8000-000000000000";
export const PROBE_UUID_2 = "00000000-0000-4000-8000-000000000001";

export function loadIntegrationEnv() {
    const envFile = path.join(ROOT_DIR, ".env.integration");
    if (!fs.existsSync(envFile)) {
        return;
    }

    for (const rawLine of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#") || !line.includes("=")) {
            continue;
        }
        const idx = line.indexOf("=");
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
        if (key && process.env[key] === undefined) {
            process.env[key] = val;
        }
    }
}

loadIntegrationEnv();

export function isIsolatedIntegrationEnabled() {
    return (process.env.CIRCLEUP_INTEGRATION_ISOLATED || "").trim().toLowerCase() === "true";
}

export function isLocationMediaE2eEnabled() {
    return (process.env.CIRCLEUP_LOCATION_MEDIA_ISOLATED || "").trim().toLowerCase() === "true";
}

export const ENDPOINTS = {
    auth: process.env.AUTH_BASE_URL || "http://127.0.0.1:5001",
    group: process.env.GROUP_BASE_URL || "http://127.0.0.1:3002",
    location: process.env.LOCATION_BASE_URL || "http://127.0.0.1:5000",
    media: process.env.MEDIA_BASE_URL || "http://127.0.0.1:5004",
    messaging: process.env.MESSAGING_BASE_URL || "http://127.0.0.1:5005"
};

export function createExpiredJwt() {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const payload = Buffer.from(
        JSON.stringify({
            sub: PROBE_UUID,
            aud: "authenticated",
            role: "authenticated",
            iat: 1600000000,
            exp: 1600003600
        })
    ).toString("base64url");
    const sig = crypto.randomBytes(32).toString("base64url");
    return `${header}.${payload}.${sig}`;
}

export async function httpRequest(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
    try {
        const res = await fetch(url, {
            method: options.method || "GET",
            headers: options.headers || {},
            body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
            signal: controller.signal
        });
        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            json = null;
        }
        return {
            status: res.status,
            headers: res.headers,
            text,
            json
        };
    } finally {
        clearTimeout(timer);
    }
}

export function assertNoSensitiveLeak(text) {
    const body = String(text || "");
    const forbidden = [
        "sb_secret_",
        "BEGIN PRIVATE KEY",
        "BEGIN RSA PRIVATE KEY",
        "eyJhbGci",
        "service_role",
        "postgres://",
        "postgresql://"
    ];
    for (const marker of forbidden) {
        if (body.includes(marker)) {
            throw new Error(`Sensitive marker leaked in response: ${marker}`);
        }
    }
}

export async function runInContainer(serviceName, moduleScript) {
    const composeEnv = {
        ...process.env,
        CIRCLEUP_CERT_DIR: process.env.CIRCLEUP_CERT_DIR || "./services/group-service/certs",
        LOCATION_CERT_DIR: process.env.LOCATION_CERT_DIR || "./services/location-service/certs"
    };

    const composeFiles = fs.existsSync(path.join(ROOT_DIR, "compose.local-test.yaml"))
        ? ["-f", "docker-compose.yml", "-f", "compose.local-test.yaml"]
        : ["-f", "docker-compose.yml"];

    const child = execFileAsync(
        "docker",
        ["compose", ...composeFiles, "exec", "-T", serviceName, "node", "--input-type=module", "-"],
        {
            cwd: ROOT_DIR,
            env: composeEnv,
            maxBuffer: 4 * 1024 * 1024,
            timeout: 30000
        }
    );
    child.child.stdin.write(moduleScript);
    child.child.stdin.end();

    const { stdout, stderr } = await child;
    const markerLine = stdout
        .trim()
        .split(/\r?\n/)
        .reverse()
        .find((line) => line.startsWith("__RESULT__:"));

    if (!markerLine) {
        throw new Error(`Container ${serviceName} did not emit __RESULT__. stderr=${stderr}`);
    }

    return JSON.parse(markerLine.slice("__RESULT__:".length));
}
