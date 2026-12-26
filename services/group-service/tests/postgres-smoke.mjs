// Requires local Docker. No host socket or persistent database volume is exposed.
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const name = "cu-pg-" + randomUUID();
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8", stdio: "pipe" }).trim();
const dir = new URL("../migrations/", import.meta.url);
const migration = n => readFileSync(new URL(readdirSync(dir).find(f => f.startsWith(String(n).padStart(3, "0") + "_")), dir), "utf8");
const command = ["exec", "-i", name, "psql", "-XqAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"];
function sql(query, expected) {
    try {
        const result = execFileSync("docker", command, { input: query, stdio: "pipe", encoding: "utf8" }).trim();
        assert.ok(!expected, "expected SQL rejection");
        return result;
    } catch (e) {
        if (!expected || !e.stderr?.includes(expected)) throw e;
    }
}
const owner = randomUUID(), member = randomUUID();
const role = "SET ROLE service_role; SET search_path=group_service;";
const rollback = "BEGIN; DROP TABLE group_service.call_participants; DROP TABLE group_service.call_sessions; DROP FUNCTION group_service.guard_call_admission(),group_service.guard_call_state(),group_service.call_allowed(uuid,uuid,text,uuid); COMMIT;";
let phase = "startup";
const container = docker("run", "--rm", "-d", "--name", name, "--network", "none",
    "--tmpfs", "/var/lib/postgresql/data", "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
    "postgres:17-alpine", "-c", "listen_addresses=");
try {
    for (let i = 0; i < 60; i++) {
        try { if (docker("exec", name, "pg_isready", "-U", "postgres").includes("accepting")) break; }
        catch { await delay(250); }
    }
    await delay(1000);
    console.log("PostgreSQL", sql("SHOW server_version;"));
    sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
    for (let n = 1; n <= 14; n++) {
        phase = "migration " + n;
        sql(migration(n));
    }
    phase = "catalog supplement";
    sql(readFileSync(new URL("../../../docs/016_call_prerequisites.sql", import.meta.url), "utf8"));
    phase = "clean install";
    sql(migration(16));
    sql(rollback);
    phase = "baseline upgrade";
    const g = sql(role + "SELECT id FROM create_group('test',null,'" + owner + "');");
    const m = sql(role + "INSERT INTO group_members(group_id,user_id) VALUES ('" + g + "','" + member + "') RETURNING id;");
    sql("INSERT INTO group_service.group_features VALUES ('" + g + "','VOICE_CALLS',true);");
    sql(migration(16));
    const insert = "INSERT INTO call_sessions(group_id,created_by,call_type,room_name) VALUES ('" + g + "','" + member + "','voice',gen_random_uuid()::text);";
    sql(role + insert.replace("'voice'", "'video'"), "CU403");
    sql(role + "BEGIN;" + insert + "ROLLBACK;");
    assert.equal(sql(role + "SELECT count(*) FROM call_sessions;"), "0");
    phase = "race";
    const concurrent = actor => new Promise(resolve => {
        const proc = execFile("docker", command, (error, out, err) =>
            resolve(!error ? "ok" : err.includes("23505") ? "duplicate" : "error"));
        proc.stdin.end(role + "BEGIN;" + insert.replace(member, actor) + "SELECT pg_sleep(1); COMMIT;");
    });
    assert.deepEqual((await Promise.all([concurrent(owner), concurrent(member)])).sort(), ["duplicate", "ok"]);
    phase = "lifecycle";
    sql(role + "UPDATE call_sessions SET status='ended',ended_at=now();", "P0001");
    sql(role + "UPDATE call_sessions SET status='active',started_at=now(),room_sid='test';");
    const admit = "INSERT INTO call_participants(call_id,user_id,membership_id) SELECT id,'" + member + "','" + m + "' FROM call_sessions";
    sql(role + admit + ";");
    sql(role + admit + ";", "23505");
    sql(role + admit + " ON CONFLICT(call_id,user_id) DO UPDATE SET authorized_at=now();");
    sql(role + admit.replace(m, randomUUID()) + ";", "CU403");
    sql(role + "UPDATE call_sessions SET status='ending',ended_by='" + member + "';", "CU403");
    // A second connection attempting to admit while the end transaction
    // holds the session lock must see the committed ending state.
    phase = "admission race";
    const endProcess = execFile("docker", command);
    const endDone = new Promise(resolve => endProcess.once("close", resolve));
    endProcess.stdin.write(role + "BEGIN; UPDATE call_sessions SET status='ending',ended_by='" + owner +
        "'; SELECT 'locked';\n");
    await new Promise((resolve, reject) => {
        endProcess.stdout.once("data", resolve);
        endProcess.once("exit", () => reject(Error("end transaction exited early")));
    });
    const late = new Promise(resolve => {
        const proc = execFile("docker", command, (error, out, err) => resolve(!!error && err.includes("CU409")));
        proc.stdin.end(role + admit + " ON CONFLICT DO NOTHING;");
    });
    await delay(350);
    endProcess.stdin.end("COMMIT;");
    assert.equal(await endDone, 0);
    assert.ok(await late);
    phase = "privileges";
    for (const user of ["anon", "authenticated"]) sql("SET ROLE " + user + "; SELECT * FROM group_service.call_sessions;", "42501");
    sql(role + "DELETE FROM call_sessions;", "42501");
    assert.equal(sql("SELECT count(*) FROM pg_class WHERE relnamespace='group_service'::regnamespace AND relname IN ('call_sessions','call_participants') AND relrowsecurity;"), "2");
    phase = "group deletion";
    sql(role + "DELETE FROM groups;");
    assert.equal(sql(role + "SELECT count(*) FROM call_sessions WHERE group_id IS NULL AND room_sid='test';"), "1");
    assert.ok(Number(sql(role + "SELECT count(*) FROM location_cleanup_outbox;")) > 0);
    assert.equal(sql(role + "SELECT status FROM call_sessions;"), "ending");
    sql(role + admit + " ON CONFLICT DO NOTHING;", "CU409");
    sql(role + "UPDATE call_sessions SET status='ended',ended_at=now();");
    phase = "rollback";
    sql(rollback);
    assert.equal(sql("SELECT to_regclass('group_service.call_sessions') IS NULL;"), "t");
    console.log("001-014, clean 016, upgrade, independent transactions, guards, RLS, cleanup and rollback passed");
} catch (error) {
    console.error("Failed", phase, error.stderr?.match(/ERROR:\s+[A-Z0-9]{5}/)?.[0] ?? error.code);
    process.exitCode = 1;
} finally {
    docker("rm", "-f", container);
}
