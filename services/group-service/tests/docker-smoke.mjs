// Run against an explicitly tagged local Group test build. Disposable Docker project only.
import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomUUID, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import grpc from "@grpc/grpc-js";
import loader from "@grpc/proto-loader";

const tag = process.argv[2];
assert.ok(/^circleup-group-service:(?:phase2|rc)-[a-z0-9]+$/.test(tag));
const dir = mkdtempSync(join(tmpdir(), "cu-container-"));
const secret = () => randomBytes(32).toString("hex");
const project = "cu-" + randomUUID();
const compose = ["compose", "--env-file", process.platform === "win32" ? "NUL" : "/dev/null",
    "-p", project, "-f", fileURLToPath(new URL("../demo/compose.yaml", import.meta.url))];
const env = {
    ...process.env, LIVEKIT_API_KEY: randomUUID(), LIVEKIT_API_SECRET: secret(),
    MEDIA_SERVICE_GRPC_KEY: secret(), SUPABASE_URL: "http://127.0.0.1:1", SUPABASE_SECRET_KEY: secret(),
    SUPABASE_SCHEMA: "group_service", AUTH_SUPABASE_URL: "http://127.0.0.1:1", AUTH_SUPABASE_PUBLISHABLE_KEY: secret()
};
const docker = (args, input) => execFileSync("docker", args, { env, input, stdio: "pipe", encoding: "utf8" }).trim();
const keepAlive = setInterval(() => {}, 1000);
let id, client, phase = "certificate";
try {
    execFileSync(process.env.OPENSSL_EXE || "openssl", ["req", "-x509", "-nodes", "-days", "1",
        "-newkey", "rsa:2048", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
        "-out", join(dir, "group.crt"), "-keyout", join(dir, "group.key")], { stdio: "ignore" });
    phase = "image";
    const image = JSON.parse(docker(["image", "inspect", "--format", "{{json .Config}}", tag]));
    assert.equal(image.User, "node");
    assert.deepEqual(Object.keys(image.ExposedPorts).sort(), ["3002/tcp", "50052/tcp"]);
    assert.ok(!image.Env.some(v => /SECRET|TOKEN|PASSWORD|SUPABASE|GRPC_KEY|LIVEKIT/.test(v)));
    assert.equal(docker(["run", "--rm", "--network", "none", tag, "find", "/app", "-type", "f", "(",
        "-name", ".env*", "-o", "-name", "*.key", "-o", "-name", "*.pem", "-o", "-name", "*.crt", ")"]), "");
    assert.equal(docker(["run", "--rm", "--network", "none", tag, "find", "/app", "-maxdepth", "1",
        "(", "-name", "tests", "-o", "-name", "demo", "-o", "-name", "migrations", ")"]), "");
    phase = "lab";
    docker([...compose, "up", "-d", "--pull", "never"]);
    phase = "startup";
    id = docker(["run", "-d", "--name", project + "-group", "--network", project + "_default",
        "--mount", "type=bind,source=" + dir + ",target=/app/certs,readonly",
        "-p", "127.0.0.1::3002", "-p", "127.0.0.1::50052", "-e", "GRPC_HOST=0.0.0.0",
        "-e", "GRPC_TLS_CERT_PATH=/app/certs/group.crt", "-e", "GRPC_TLS_KEY_PATH=/app/certs/group.key",
        ...["MEDIA_SERVICE_GRPC_KEY", "SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_SCHEMA",
            "AUTH_SUPABASE_URL", "AUTH_SUPABASE_PUBLISHABLE_KEY"].flatMap(name => ["-e", name]), tag]);
    const port = p => docker(["port", id, String(p)]).split(":").at(-1);
    const base = "http://127.0.0.1:" + port(3002);
    phase = "health";
    for (let i = 0; i < 25; i++) {
        try { if ((await fetch(base + "/health", { signal: AbortSignal.timeout(1500) })).ok) break; } catch {}
        await delay(400);
    }
    assert.equal((await fetch(base + "/health")).status, 200);
    assert.equal((await fetch(base + "/api/webhooks/livekit", { method: "POST" })).status, 404);
    phase = "TLS";
    const service = grpc.loadPackageDefinition(loader.loadSync(fileURLToPath(
        new URL("../../../proto/group.proto", import.meta.url)), { keepCase: true })).circleup.group.v1.GroupService;
    client = new service("localhost:" + port(50052), grpc.credentials.createSsl(readFileSync(join(dir, "group.crt"))));
    const meta = new grpc.Metadata();
    meta.set("x-service-name", "media-service");
    meta.set("x-service-key", env.MEDIA_SERVICE_GRPC_KEY);
    const code = await new Promise(resolve => client.checkGroupExists({ group_id: "invalid" }, meta,
        { deadline: Date.now() + 5000 }, error => resolve(error?.code)));
    assert.equal(code, grpc.status.INVALID_ARGUMENT);
    phase = "room";
    const script = [
        "import {RoomServiceClient} from 'livekit-server-sdk';",
        "const config=JSON.parse(await new Response(process.stdin).text());",
        "const rooms=new RoomServiceClient('http://livekit:7880',config.key,config.secret);",
        "const room=await rooms.createRoom({name:crypto.randomUUID()});",
        "if(!room.sid) throw Error();",
        "await rooms.deleteRoom(room.name);",
        "if((await rooms.listRooms()).length) throw Error();"
    ].join("\n");
    docker(["exec", "-i", id, "node", "--input-type=module", "-e", script],
        JSON.stringify({ key: env.LIVEKIT_API_KEY, secret: env.LIVEKIT_API_SECRET }));
    phase = "shutdown";
    // Keep the host client event loop free to process HTTP/2 GOAWAY during drain.
    await promisify(execFile)("docker", ["stop", "--timeout", "30", id], { env });
    const logs = docker(["logs", id]);
    console.log("Shutdown markers", ["Shutting down", "REST server stopped", "gRPC server stopped", "All servers stopped"].map(s => logs.includes(s)),
        "exit", docker(["inspect", "--format", "{{.State.ExitCode}}", id]));
    assert.ok(logs.includes("All servers stopped"));
    assert.equal(docker(["inspect", "--format", "{{.State.ExitCode}}", id]), "0");
    console.log("Group image, REST, default disabled, TLS validation, Docker LiveKit room and bounded exit passed");
    // Check a normal drain separately from the host-forwarded connection.
    phase = "normal drain";
    docker(["start", id]);
    for (let i = 0; i < 30; i++) {
        if (docker(["logs", id]).split("REST and gRPC servers started successfully").length === 3) break;
        await delay(300);
    }
    docker(["stop", "--timeout", "30", id]);
    const normal = docker(["logs", id]).split("REST and gRPC servers started successfully").at(-1);
    assert.ok(normal.includes("gRPC server stopped successfully") && normal.includes("All servers stopped"));
    assert.equal(docker(["inspect", "--format", "{{.State.ExitCode}}", id]), "0");
    console.log("Normal graceful shutdown passed");
} catch (error) {
    console.error("Docker smoke failed", phase, error.code ?? error.status);
    process.exitCode = 1;
} finally {
    clearInterval(keepAlive);
    if (client) client.close();
    if (id) docker(["rm", "-f", id]);
    docker([...compose, "down"]);
    rmSync(dir, { recursive: true, force: true });
}
