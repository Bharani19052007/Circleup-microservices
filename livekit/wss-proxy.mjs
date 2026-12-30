import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const LISTEN_HOST = process.env.WSS_LISTEN_HOST || "0.0.0.0";
const LISTEN_PORT = Number(process.env.WSS_LISTEN_PORT || 17443);
const UPSTREAM_HOST = process.env.LIVEKIT_UPSTREAM_HOST || "livekit";
const UPSTREAM_PORT = Number(process.env.LIVEKIT_UPSTREAM_PORT || 7880);
const CERT_PATH = process.env.WSS_CERT_PATH || "/app/certs/livekit-wss.crt";
const KEY_PATH = process.env.WSS_KEY_PATH || "/app/certs/livekit-wss.key";

function safePath(rawUrl) {
    if (typeof rawUrl !== "string") return "/";
    const idx = rawUrl.indexOf("?");
    return idx === -1 ? rawUrl : rawUrl.slice(0, idx);
}

function logEvent(fields) {
    // Query strings (including ?access_token=...) and Authorization headers are NEVER logged.
    console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        service: "livekit-wss-proxy",
        ...fields
    }));
}

const server = https.createServer({
    cert: fs.readFileSync(CERT_PATH),
    key: fs.readFileSync(KEY_PATH),
    minVersion: "TLSv1.2"
}, (req, res) => {
    const startedAt = Date.now();
    const pathOnly = safePath(req.url);

    const upstreamReq = http.request({
        host: UPSTREAM_HOST,
        port: UPSTREAM_PORT,
        method: req.method,
        path: req.url,
        headers: {
            ...req.headers,
            host: `${UPSTREAM_HOST}:${UPSTREAM_PORT}`,
            "x-forwarded-proto": "https"
        }
    }, (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
        upstreamRes.pipe(res);
        logEvent({
            transport: "https",
            method: req.method,
            path: pathOnly,
            statusCode: upstreamRes.statusCode || 502,
            responseTimeMs: Date.now() - startedAt
        });
    });

    upstreamReq.on("error", () => {
        if (!res.headersSent) {
            res.writeHead(502, { "content-type": "text/plain" });
        }
        res.end("Bad Gateway");
        logEvent({
            level: "warn",
            transport: "https",
            method: req.method,
            path: pathOnly,
            statusCode: 502,
            responseTimeMs: Date.now() - startedAt
        });
    });

    req.pipe(upstreamReq);
});

server.on("upgrade", (req, clientSocket, head) => {
    const startedAt = Date.now();
    const pathOnly = safePath(req.url);

    const upstreamSocket = net.connect(UPSTREAM_PORT, UPSTREAM_HOST, () => {
        const headers = [];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
            const name = req.rawHeaders[i];
            const value = req.rawHeaders[i + 1];
            if (name.toLowerCase() === "host") continue;
            headers.push(`${name}: ${value}`);
        }
        headers.push(`Host: ${UPSTREAM_HOST}:${UPSTREAM_PORT}`);
        headers.push("X-Forwarded-Proto: https");

        upstreamSocket.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${headers.join("\r\n")}\r\n\r\n`);
        if (head && head.length > 0) {
            upstreamSocket.write(head);
        }

        clientSocket.pipe(upstreamSocket);

        let headerLogged = false;
        upstreamSocket.on("data", (chunk) => {
            if (!headerLogged) {
                headerLogged = true;
                const firstLine = chunk.subarray(0, Math.min(chunk.length, 64)).toString("latin1").split("\r\n")[0];
                const match = /^HTTP\/\d\.\d\s+(\d{3})/.exec(firstLine);
                logEvent({
                    transport: "wss",
                    method: req.method,
                    path: pathOnly,
                    statusCode: match ? Number(match[1]) : 0,
                    responseTimeMs: Date.now() - startedAt
                });
            }
            clientSocket.write(chunk);
        });
        upstreamSocket.on("end", () => clientSocket.end());
    });

    const closeBoth = () => {
        clientSocket.destroy();
        upstreamSocket.destroy();
    };

    upstreamSocket.on("error", () => {
        try {
            clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        } catch {
            // Ignore write errors
        }
        closeBoth();
        logEvent({
            level: "warn",
            transport: "wss",
            method: req.method,
            path: pathOnly,
            statusCode: 502,
            responseTimeMs: Date.now() - startedAt
        });
    });

    clientSocket.on("error", closeBoth);
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
    logEvent({ event: "listening", host: LISTEN_HOST, port: LISTEN_PORT, upstream: `${UPSTREAM_HOST}:${UPSTREAM_PORT}` });
});

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 5000).unref();
    });
}
