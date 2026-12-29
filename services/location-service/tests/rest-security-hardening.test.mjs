import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.NODE_ENV = "test";
process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_KEY ||= "sb_secret_test_placeholder";

const { createApp } = await import(`${SERVICE_DIR}/src/app.js`);
const { createRateLimiter } = await import(`${SERVICE_DIR}/src/middleware/rateLimit.js`);
const { validateCreatePin } = await import(`${SERVICE_DIR}/src/middleware/pin.validation.middleware.js`);
const {
    locationProto,
    createLocationGrpcServer,
    startLocationGrpcServer,
    stopLocationGrpcServer
} = await import(`${SERVICE_DIR}/src/grpc/location.server.js`);

async function withServer(app, fn) {
    const server = createServer(app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    try {
        await fn(`http://127.0.0.1:${port}`);
    } finally {
        await new Promise((r) => server.close(r));
    }
}

test("Location REST rejects unconfigured CORS origins, sanitizes x-request-id, returns 400 on malformed JSON, and rate limits", async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, max: 2, message: "Rate limit hit" });
    const app = createApp({
        allowedOrigins: [],
        rateLimit: limiter
    });

    await withServer(app, async (baseUrl) => {
        const health = await fetch(`${baseUrl}/health`, {
            headers: {
                Origin: "https://evil.example",
                "x-request-id": "bad id with spaces!@#"
            }
        });
        assert.equal(health.status, 200);
        assert.equal(health.headers.get("access-control-allow-origin"), null);
        assert.match(health.headers.get("x-request-id"), /^[0-9a-f-]{36}$/i);

        const badJson = await fetch(`${baseUrl}/location/start`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{not-json"
        });
        assert.equal(badJson.status, 400);
        const errBody = await badJson.json();
        assert.equal(errBody.message, "Invalid JSON request body");

        const first = await fetch(`${baseUrl}/location/live/not-a-uuid`);
        assert.equal(first.status, 401);

        const second = await fetch(`${baseUrl}/location/live/not-a-uuid`);
        assert.equal(second.status, 401);

        const third = await fetch(`${baseUrl}/location/live/not-a-uuid`);
        assert.equal(third.status, 429);
    });
});

test("Location pin validation enforces bounded printable label length and trims label", () => {
    const res = {
        statusCode: null,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        }
    };

    const reqOversized = {
        body: {
            groupId: "11111111-1111-4111-8111-111111111111",
            latitude: 12.9,
            longitude: 77.6,
            label: "a".repeat(101)
        }
    };
    validateCreatePin(reqOversized, res, () => {
        throw new Error("Should have rejected oversized label");
    });
    assert.equal(res.statusCode, 400);

    let nextCalled = false;
    const reqValid = {
        body: {
            groupId: "11111111-1111-4111-8111-111111111111",
            latitude: 12.9,
            longitude: 77.6,
            label: "  Meetup Gate  "
        }
    };
    validateCreatePin(reqValid, res, () => {
        nextCalled = true;
    });
    assert.equal(nextCalled, true);
    assert.equal(reqValid.body.label, "Meetup Gate");
});

test("Location StopUserLocationSharing forwards reason to service handler over TLS", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "circleup-loc-sec-"));
    const caKey = path.join(tmpDir, "ca.key");
    const caCert = path.join(tmpDir, "ca.pem");
    const srvKey = path.join(tmpDir, "loc.key");
    const srvCsr = path.join(tmpDir, "loc.csr");
    const srvCert = path.join(tmpDir, "loc.crt");
    const ext = path.join(tmpDir, "loc.ext");
    fs.writeFileSync(ext, "subjectAltName=DNS:location-service\n");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", caKey, "-out", caCert, "-days", "2", "-subj", "/CN=CA"], { stdio: "ignore" });
    execFileSync("openssl", ["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", srvKey, "-out", srvCsr, "-subj", "/CN=location-service"], { stdio: "ignore" });
    execFileSync("openssl", ["x509", "-req", "-in", srvCsr, "-CA", caCert, "-CAkey", caKey, "-CAcreateserial", "-out", srvCert, "-days", "2", "-extfile", ext], { stdio: "ignore" });

    let capturedReason = null;
    const keys = {
        AUTH_SERVICE_SECRET: "1".repeat(64),
        GROUP_TO_LOCATION_GRPC_KEY: "2".repeat(64)
    };
    const server = createLocationGrpcServer({
        env: keys,
        stopUserLocationSharing: async (_userId, reason) => {
            capturedReason = reason;
            return { success: true, message: "stopped", stopped_count: 1 };
        }
    });

    const { port } = await startLocationGrpcServer({
        server,
        env: {
            ...keys,
            LOCATION_GRPC_HOST: "127.0.0.1",
            LOCATION_GRPC_PORT: "0",
            LOCATION_GRPC_CERT_PATH: srvCert,
            LOCATION_GRPC_KEY_PATH: srvKey
        }
    });

    const client = new locationProto.LocationService(
        `127.0.0.1:${port}`,
        grpc.credentials.createSsl(fs.readFileSync(caCert)),
        { "grpc.ssl_target_name_override": "location-service", "grpc.default_authority": "location-service" }
    );

    try {
        const meta = new grpc.Metadata();
        meta.set("x-service-name", "auth-user-service");
        meta.set("x-service-key", keys.AUTH_SERVICE_SECRET);
        await new Promise((resolve, reject) => {
            client.StopUserLocationSharing(
                { user_id: "11111111-1111-4111-8111-111111111111", scope: "ALL_SESSIONS", reason: "ACCOUNT_DELETION" },
                meta,
                (err, res) => (err ? reject(err) : resolve(res))
            );
        });
        assert.equal(capturedReason, "ACCOUNT_DELETION");
    } finally {
        client.close();
        await stopLocationGrpcServer(server);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
