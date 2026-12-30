import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import { startExpenseGrpcServer, validateExpenseGrpcConfig } from "../src/grpc/expense.server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(__dirname, "../src/proto/expense.proto");
const OPENSSL = process.env.OPENSSL_EXE || "openssl";

function genCerts(dir) {
    const ext = path.join(dir, "srv.ext");
    fs.writeFileSync(ext, "subjectAltName=DNS:expense-service\nextendedKeyUsage=serverAuth\n");
    execFileSync(OPENSSL, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "ca.key"), "-out", path.join(dir, "ca.pem"), "-days", "2", "-subj", "/CN=CircleUp-Test-CA"], { stdio: "ignore" });
    execFileSync(OPENSSL, ["req", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "srv.key"), "-out", path.join(dir, "srv.csr"), "-subj", "/CN=expense-service"], { stdio: "ignore" });
    execFileSync(OPENSSL, ["x509", "-req", "-in", path.join(dir, "srv.csr"), "-CA", path.join(dir, "ca.pem"), "-CAkey", path.join(dir, "ca.key"), "-CAcreateserial", "-out", path.join(dir, "srv.crt"), "-days", "2", "-extfile", ext], { stdio: "ignore" });
}

test("Expense gRPC TLS server enforces directional keys, allowlist, hostname SAN, and distinct key startup validation", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cu-p11-tls-"));
    const authKey = randomBytes(32).toString("hex");
    const groupKey = randomBytes(32).toString("hex");
    let srv = null;

    try {
        genCerts(tmp);
        // Reject reused directional keys on startup
        assert.throws(() => validateExpenseGrpcConfig({
            NODE_ENV: "test",
            GRPC_PORT: "0",
            GRPC_TLS_CERT_PATH: path.join(tmp, "srv.crt"),
            GRPC_TLS_KEY_PATH: path.join(tmp, "srv.key"),
            AUTH_TO_EXPENSE_GRPC_KEY: authKey,
            GROUP_TO_EXPENSE_GRPC_KEY: authKey
        }), /distinct/);

        srv = await startExpenseGrpcServer({
            env: {
                NODE_ENV: "test",
                GRPC_HOST: "127.0.0.1",
                GRPC_PORT: "0",
                GRPC_TLS_CERT_PATH: path.join(tmp, "srv.crt"),
                GRPC_TLS_KEY_PATH: path.join(tmp, "srv.key"),
                AUTH_TO_EXPENSE_GRPC_KEY: authKey,
                GROUP_TO_EXPENSE_GRPC_KEY: groupKey
            },
            expenseService: {
                async getGroupSummaryForGrpc({ groupId, currency }) {
                    return { group_id: groupId, currency, active_expense_count: 2, total_spent_minor: "5000", confirmed_settlements_minor: "1000" };
                },
                async checkUserHasUnsettledBalanceForGrpc() {
                    return { has_unsettled: true, unsettled_groups_count: 1 };
                },
                async handleAccountLifecycleEvent() {
                    return { accepted: true, duplicate: false, stale: false };
                }
            }
        });

        const pkgDef = protoLoader.loadSync(PROTO_PATH, { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true });
        const ExpenseService = grpc.loadPackageDefinition(pkgDef).circleup.expense.v1.ExpenseService;
        const ca = fs.readFileSync(path.join(tmp, "ca.pem"));

        const client = new ExpenseService(`127.0.0.1:${srv.port}`, grpc.credentials.createSsl(ca), { "grpc.ssl_target_name_override": "expense-service" });
        const badHostClient = new ExpenseService(`127.0.0.1:${srv.port}`, grpc.credentials.createSsl(ca), { "grpc.ssl_target_name_override": "wrong-service" });

        const call = (c, method, req, metaPairs = []) => new Promise((resolve) => {
            const md = new grpc.Metadata();
            for (const [k, v] of metaPairs) md.add(k, v);
            c[method](req, md, { deadline: new Date(Date.now() + 4000) }, (err, res) => resolve({ err, res }));
        });

        const gid = randomUUID();
        const uid = randomUUID();

        // Exercise the real peer clients against the isolated Expense server.
        const group = await import("../../group-service/src/grpc/expense.client.js");
        const auth = await import("../../auth-user-service/src/grpc/client/expense.client.js");
        const config = {
            NODE_ENV: "test", GROUP_TO_EXPENSE_GRPC_KEY: groupKey, AUTH_TO_EXPENSE_GRPC_KEY: authKey,
            EXPENSE_GRPC_HOST: "127.0.0.1", EXPENSE_SERVICE_HOST: "127.0.0.1",
            EXPENSE_GRPC_PORT: String(srv.port), EXPENSE_SERVICE_PORT: String(srv.port),
            EXPENSE_GRPC_TLS_SERVER_NAME: "expense-service", EXPENSE_SERVICE_TLS_SERVER_NAME: "expense-service",
            EXPENSE_GRPC_CA_PATH: path.join(tmp, "ca.pem"), EXPENSE_SERVICE_CA_PATH: path.join(tmp, "ca.pem")
        };
        const saved = Object.fromEntries(Object.keys(config).map(k => [k, process.env[k]]));
        try {
            Object.assign(process.env, config);
            assert.equal((await group.getGroupExpenseSummary(gid)).active_expense_count, 2);
            assert.equal((await group.checkUserHasUnsettledBalance(uid, gid)).has_unsettled, true);
            const ack = await auth.notifyExpenseAccountLifecycle({ event_id: randomUUID(), user_id: uid,
                status: "DELETED", account_version: 2, occurred_at: new Date().toISOString() });
            assert.equal(ack.accepted, true);
        } finally {
            group.closeExpenseClient();
            auth.closeExpenseClient();
            for (const [name, value] of Object.entries(saved)) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
        }

        // 1. Valid group-service -> GetGroupExpenseSummary
        const okGrp = await call(client, "GetGroupExpenseSummary", { group_id: gid, currency: "INR" }, [["x-service-name", "group-service"], ["x-service-key", groupKey]]);
        assert.equal(okGrp.err, null);
        assert.equal(okGrp.res.total_spent_minor, "5000");

        // 2. Valid auth-user-service -> NotifyAccountLifecycle
        const okAuth = await call(client, "NotifyAccountLifecycle", { event_id: randomUUID(), user_id: uid, status: "SUSPENDED", account_version: "1", occurred_at: "2026-12-30T00:00:00Z" }, [["x-service-name", "auth-user-service"], ["x-service-key", authKey]]);
        assert.equal(okAuth.err, null);
        assert.equal(okAuth.res.accepted, true);

        // 3. Wrong RPC allowlist: group-service calling NotifyAccountLifecycle -> PERMISSION_DENIED
        const denied = await call(client, "NotifyAccountLifecycle", { event_id: randomUUID(), user_id: uid, status: "DELETED", account_version: "2", occurred_at: "2026-12-30T00:00:00Z" }, [["x-service-name", "group-service"], ["x-service-key", groupKey]]);
        assert.equal(denied.err?.code, grpc.status.PERMISSION_DENIED);

        // 4. Wrong key & duplicate metadata -> UNAUTHENTICATED
        const badKey = await call(client, "GetGroupExpenseSummary", { group_id: gid, currency: "INR" }, [["x-service-name", "group-service"], ["x-service-key", authKey]]);
        assert.equal(badKey.err?.code, grpc.status.UNAUTHENTICATED);
        const dupMeta = await call(client, "GetGroupExpenseSummary", { group_id: gid, currency: "INR" }, [["x-service-name", "group-service"], ["x-service-name", "group-service"], ["x-service-key", groupKey]]);
        assert.equal(dupMeta.err?.code, grpc.status.UNAUTHENTICATED);

        // 5. Hostname mismatch rejected by TLS
        const hostFail = await call(badHostClient, "GetGroupExpenseSummary", { group_id: gid, currency: "INR" }, [["x-service-name", "group-service"], ["x-service-key", groupKey]]);
        assert.ok(hostFail.err);

        client.close();
        badHostClient.close();
    } finally {
        if (srv) await srv.stop();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});
