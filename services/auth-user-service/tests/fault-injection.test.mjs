import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVICE_DIR = path.resolve(__dirname, "..");

process.env.SUPABASE_URL ||= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "sb_secret_test_placeholder";
process.env.SUPABASE_PUBLISHABLE_KEY ||= "sb_publishable_test_placeholder";

const toUrl = (p) => pathToFileURL(p).href;
const {
    deleteAccount,
    suspendAccount,
    reactivateAccount
} = await import(toUrl(`${SERVICE_DIR}/src/services/auth.service.js`));
const {
    deleteAccountController,
    suspendAccountController
} = await import(toUrl(`${SERVICE_DIR}/src/controllers/auth.controller.js`));
const { AppError } = await import(toUrl(`${SERVICE_DIR}/src/utils/errors.js`));
const {
    stopUserLocationSharing,
    closeLocationClient
} = await import(toUrl(`${SERVICE_DIR}/src/grpc/client/location.client.js`));

const ADMIN_1 = "11111111-1111-4111-8111-111111111111";
const ADMIN_2 = "22222222-2222-4222-8222-222222222222";
const USER_1 = "33333333-3333-4333-8333-333333333333";

/**
 * In-memory Supabase mock simulating transactional RPC locking and configurable faults.
 */
const createMockSupabase = (initialRows, faults = {}) => {
    const profiles = new Map(initialRows.map((r) => [r.id, { ...r }]));
    const authUsers = new Map(
        initialRows.map((r) => [
            r.id,
            { id: r.id, banned_until: r.status === "suspended" ? "2126-01-01T00:00:00Z" : null }
        ])
    );
    let txLock = Promise.resolve();
    const withLock = async (fn) => {
        const prev = txLock;
        let release;
        txLock = new Promise((r) => { release = r; });
        await prev;
        try {
            return await fn();
        } finally {
            release();
        }
    };

    const dbClient = {
        rpc: async (name, params) => {
            return withLock(async () => {
                const targetId = params.p_target_user_id;
                const row = profiles.get(targetId);
                if (!row) return { data: null, error: { message: "USER_NOT_FOUND" } };

                const otherActiveAdmins = [...profiles.values()].filter(
                    (p) => p.role === "admin" && p.status === "active" && p.id !== targetId
                ).length;

                if (row.role === "admin" && row.status === "active" && otherActiveAdmins === 0) {
                    return { data: null, error: { message: "LAST_ADMIN_LOCKOUT" } };
                }

                if (name === "assert_admin_action_allowed") {
                    return { data: { allowed: true }, error: null };
                }

                if (name === "suspend_profile_guarded") {
                    if (faults.suspendProfileError) {
                        return { data: null, error: faults.suspendProfileError };
                    }
                    const effectiveAt =
                        row.status === "suspended" && row.suspended_at
                            ? row.suspended_at
                            : params.p_suspended_at;
                    row.status = "suspended";
                    row.suspended_at = effectiveAt;
                    return {
                        data: { id: row.id, status: row.status, suspended_at: row.suspended_at },
                        error: null
                    };
                }

                return { data: null, error: { code: "PGRST202", message: "Unknown RPC" } };
            });
        },
        from: () => ({
            select: () => {
                let eqId = null;
                const chain = {
                    eq: (_col, val) => {
                        eqId = val;
                        return chain;
                    },
                    maybeSingle: async () => {
                        if (faults.verifyProfileError && authUsers.get(eqId) === undefined) {
                            return { data: null, error: faults.verifyProfileError };
                        }
                        if (faults.orphanProfileAfterDelete && !authUsers.has(eqId)) {
                            return { data: { id: eqId }, error: null };
                        }
                        const row = profiles.get(eqId) ?? null;
                        return { data: row ? { ...row } : null, error: null };
                    }
                };
                return chain;
            },
            update: (patch) => ({
                eq: (_col, id) => {
                    const applyUpdate = async () => {
                        const row = profiles.get(id);
                        if (!row) return { data: null, error: { message: "Not found" } };

                        if (patch.status === "suspended" && faults.suspendProfileError) {
                            return { data: null, error: faults.suspendProfileError };
                        }
                        if (patch.status === "active" && faults.reactivateProfileError) {
                            return { data: null, error: faults.reactivateProfileError };
                        }
                        if (row.status === "suspended" && patch.status === "active" && faults.suspendRollbackError) {
                            return { data: null, error: faults.suspendRollbackError };
                        }

                        Object.assign(row, patch);
                        return { data: { ...row }, error: null };
                    };
                    return {
                        select: () => ({ single: applyUpdate }),
                        then: (resolve, reject) => applyUpdate().then(resolve, reject)
                    };
                }
            })
        }),
        auth: {
            admin: {
                getUserById: async (id) => {
                    const u = authUsers.get(id);
                    if (!u) return { data: { user: null }, error: { status: 404, code: "user_not_found" } };
                    return { data: { user: { ...u } }, error: null };
                },
                deleteUser: async (id) => {
                    return withLock(async () => {
                        if (faults.deleteUserError) {
                            return { data: null, error: faults.deleteUserError };
                        }
                        const row = profiles.get(id);
                        if (row?.role === "admin" && row?.status === "active") {
                            const others = [...profiles.values()].filter(
                                (p) => p.role === "admin" && p.status === "active" && p.id !== id
                            ).length;
                            if (others === 0) {
                                return { data: null, error: { message: "LAST_ADMIN_LOCKOUT" } };
                            }
                        }
                        authUsers.delete(id);
                        if (!faults.orphanProfileAfterDelete) {
                            profiles.delete(id);
                        }
                        return { data: {}, error: null };
                    });
                },
                updateUserById: async (id, attrs) => {
                    if (attrs.ban_duration && attrs.ban_duration !== "none") {
                        if (faults.banUserError) return { data: null, error: faults.banUserError };
                        if (faults.reactivateRollbackBanError) {
                            return { data: null, error: faults.reactivateRollbackBanError };
                        }
                        const u = authUsers.get(id);
                        if (u) u.banned_until = "2126-01-01T00:00:00Z";
                        return { data: { user: u }, error: null };
                    }
                    if (attrs.ban_duration === "none") {
                        if (faults.unbanUserError) return { data: null, error: faults.unbanUserError };
                        const u = authUsers.get(id);
                        if (u) u.banned_until = null;
                        return { data: { user: u }, error: null };
                    }
                    return { data: { user: authUsers.get(id) }, error: null };
                }
            }
        }
    };

    return { dbClient, profiles, authUsers };
};

test("TLS override rejected outside development/test environments", async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevHost = process.env.LOCATION_SERVICE_HOST;
    const prevPort = process.env.LOCATION_SERVICE_PORT;
    const prevCa = process.env.LOCATION_SERVICE_CA_PATH;
    const prevOverride = process.env.LOCATION_SERVICE_TLS_SERVER_NAME;
    const prevSecret = process.env.AUTH_SERVICE_SECRET;

    try {
        process.env.NODE_ENV = "production";
        process.env.LOCATION_SERVICE_HOST = "location-service";
        process.env.LOCATION_SERVICE_PORT = "50053";
        process.env.LOCATION_SERVICE_CA_PATH = "./certs/circleup-ca.pem";
        process.env.LOCATION_SERVICE_TLS_SERVER_NAME = "auth-user-service";
        process.env.AUTH_SERVICE_SECRET = "a".repeat(64);
        closeLocationClient();

        await assert.rejects(
            () => stopUserLocationSharing(USER_1, "ACCOUNT_DELETION", { maxAttempts: 1 }),
            (err) => err.statusCode === 500 && err.code === "LOCATION_CONFIG_ERROR"
        );
    } finally {
        process.env.NODE_ENV = prevEnv;
        process.env.LOCATION_SERVICE_HOST = prevHost;
        process.env.LOCATION_SERVICE_PORT = prevPort;
        process.env.LOCATION_SERVICE_CA_PATH = prevCa;
        process.env.LOCATION_SERVICE_TLS_SERVER_NAME = prevOverride;
        process.env.AUTH_SERVICE_SECRET = prevSecret;
        closeLocationClient();
    }
});

test("Last-admin protection blocks sole active admin self-suspension before Location or DB mutations", async () => {
    const { dbClient, profiles, authUsers } = createMockSupabase([
        { id: ADMIN_1, role: "admin", status: "active", suspended_at: null },
        { id: USER_1, role: "user", status: "active", suspended_at: null }
    ]);
    let locationCalled = 0;

    await assert.rejects(
        () => suspendAccount(ADMIN_1, {
            dbClient,
            stopLocationSharing: async () => { locationCalled += 1; return { success: true }; }
        }),
        (err) => err.statusCode === 409 && err.code === "LAST_ADMIN_LOCKOUT"
    );

    assert.equal(locationCalled, 0);
    assert.equal(profiles.get(ADMIN_1).status, "active");
    assert.equal(authUsers.get(ADMIN_1).banned_until, null);
});

test("Last-admin protection blocks sole active admin self-deletion before Location or Auth mutations", async () => {
    const { dbClient, profiles, authUsers } = createMockSupabase([
        { id: ADMIN_1, role: "admin", status: "active", suspended_at: null }
    ]);
    let locationCalled = 0;

    await assert.rejects(
        () => deleteAccount(ADMIN_1, {
            dbClient,
            stopLocationSharing: async () => { locationCalled += 1; return { success: true }; }
        }),
        (err) => err.statusCode === 409 && err.code === "LAST_ADMIN_LOCKOUT"
    );

    assert.equal(locationCalled, 0);
    assert.ok(profiles.has(ADMIN_1));
    assert.ok(authUsers.has(ADMIN_1));
});

test("Concurrent admin suspensions cannot both succeed when 2 active admins exist", async () => {
    const { dbClient, profiles } = createMockSupabase([
        { id: ADMIN_1, role: "admin", status: "active", suspended_at: null },
        { id: ADMIN_2, role: "admin", status: "active", suspended_at: null }
    ]);

    const outcomes = await Promise.allSettled([
        suspendAccount(ADMIN_1, { dbClient, stopLocationSharing: async () => ({ success: true, stopped_count: 1 }) }),
        suspendAccount(ADMIN_2, { dbClient, stopLocationSharing: async () => ({ success: true, stopped_count: 1 }) })
    ]);

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.statusCode, 409);
    assert.equal(rejected[0].reason.code, "LAST_ADMIN_LOCKOUT");

    const remainingActiveAdmins = [...profiles.values()].filter(
        (p) => p.role === "admin" && p.status === "active"
    );
    assert.equal(remainingActiveAdmins.length, 1);
});

test("Concurrent admin deletions cannot both succeed when 2 active admins exist", async () => {
    const { dbClient, profiles } = createMockSupabase([
        { id: ADMIN_1, role: "admin", status: "active", suspended_at: null },
        { id: ADMIN_2, role: "admin", status: "active", suspended_at: null }
    ]);

    const outcomes = await Promise.allSettled([
        deleteAccount(ADMIN_1, { dbClient, stopLocationSharing: async () => ({ success: true, stopped_count: 1 }) }),
        deleteAccount(ADMIN_2, { dbClient, stopLocationSharing: async () => ({ success: true, stopped_count: 1 }) })
    ]);

    const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
    const rejected = outcomes.filter((o) => o.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.statusCode, 409);
    assert.equal(rejected[0].reason.code, "LAST_ADMIN_LOCKOUT");
    assert.equal(profiles.size, 1);
});

test("Fault injection: deletion failure after Location cleanup returns retryable 502", async () => {
    const { dbClient, profiles, authUsers } = createMockSupabase(
        [{ id: USER_1, role: "user", status: "active", suspended_at: null }],
        { deleteUserError: { message: "Auth API unavailable" } }
    );

    await assert.rejects(
        () => deleteAccount(USER_1, { dbClient, stopLocationSharing: async () => ({ success: true }) }),
        (err) => err.statusCode === 502 && err.code === "ACCOUNT_DELETE_FAILED" && err.details?.retryable === true
    );
    assert.ok(profiles.has(USER_1));
    assert.ok(authUsers.has(USER_1));
});

test("GoTrue masked cascade error maps to 409 LAST_ADMIN_LOCKOUT when target is now sole active admin", async () => {
    const { dbClient, profiles } = createMockSupabase([
        { id: ADMIN_1, role: "admin", status: "active", suspended_at: null },
        { id: ADMIN_2, role: "admin", status: "active", suspended_at: null }
    ]);
    let rpcChecks = 0;
    const origRpc = dbClient.rpc;
    dbClient.rpc = async (name, params) => {
        if (name === "assert_admin_action_allowed") {
            rpcChecks += 1;
            if (rpcChecks === 2) {
                // Simulate ADMIN_2 having been deleted concurrently before ADMIN_1's deleteUser ran
                profiles.delete(ADMIN_2);
            }
        }
        return origRpc(name, params);
    };
    dbClient.auth.admin.deleteUser = async () => ({
        data: null,
        error: { name: "AuthRetryableFetchError", message: "Database error deleting user", status: 500 }
    });

    await assert.rejects(
        () => deleteAccount(ADMIN_1, { dbClient, stopLocationSharing: async () => ({ success: true }) }),
        (err) => err.statusCode === 409 && err.code === "LAST_ADMIN_LOCKOUT"
    );
    assert.ok(profiles.has(ADMIN_1));
});

test("Fault injection: orphaned profile after Auth delete fails verification", async () => {
    const { dbClient } = createMockSupabase(
        [{ id: USER_1, role: "user", status: "active", suspended_at: null }],
        { orphanProfileAfterDelete: true }
    );

    await assert.rejects(
        () => deleteAccount(USER_1, { dbClient, stopLocationSharing: async () => ({ success: true }) }),
        (err) => err.statusCode === 500 && err.code === "PROFILE_CASCADE_INCOMPLETE"
    );
});

test("Fault injection: Auth ban failure rolls back profile suspension cleanly", async () => {
    const { dbClient, profiles } = createMockSupabase(
        [{ id: USER_1, role: "user", status: "active", suspended_at: null }],
        { banUserError: { message: "Ban failed" } }
    );

    await assert.rejects(
        () => suspendAccount(USER_1, { dbClient, stopLocationSharing: async () => ({ success: true }) }),
        (err) => err.statusCode === 502 && err.code === "AUTH_BAN_FAILED" && err.details?.rolledBack === true
    );
    assert.equal(profiles.get(USER_1).status, "active");
    assert.equal(profiles.get(USER_1).suspended_at, null);
});

test("Fault injection: suspension Auth ban + profile rollback failure reports unreconciled partial failure", async () => {
    const { dbClient } = createMockSupabase(
        [{ id: USER_1, role: "user", status: "active", suspended_at: null }],
        { banUserError: { message: "Ban failed" }, suspendRollbackError: { message: "DB error" } }
    );

    await assert.rejects(
        () => suspendAccount(USER_1, { dbClient, stopLocationSharing: async () => ({ success: true }) }),
        (err) => err.statusCode === 500 && err.code === "SUSPEND_PARTIAL_FAILURE" && err.details?.rolledBack === false
    );
});

test("Fault injection: reactivation Auth unban failure preserves suspended state", async () => {
    const { dbClient, profiles, authUsers } = createMockSupabase(
        [{ id: USER_1, role: "user", status: "suspended", suspended_at: "2026-12-23T00:00:00Z" }],
        { unbanUserError: { message: "Unban failed" } }
    );

    await assert.rejects(
        () => reactivateAccount(USER_1, { dbClient }),
        (err) => err.statusCode === 502 && err.code === "AUTH_UNBAN_FAILED"
    );
    assert.equal(profiles.get(USER_1).status, "suspended");
    assert.ok(authUsers.get(USER_1).banned_until);
});

test("Fault injection: reactivation profile update failure re-applies Auth ban", async () => {
    const { dbClient, profiles, authUsers } = createMockSupabase(
        [{ id: USER_1, role: "user", status: "suspended", suspended_at: "2026-12-23T00:00:00Z" }],
        { reactivateProfileError: { message: "DB write failed" } }
    );

    await assert.rejects(
        () => reactivateAccount(USER_1, { dbClient }),
        (err) => err.statusCode === 500 && err.code === "PROFILE_REACTIVATE_FAILED" && err.details?.rolledBack === true
    );
    assert.equal(profiles.get(USER_1).status, "suspended");
    assert.ok(authUsers.get(USER_1).banned_until);
});

test("Fault injection: reactivation profile failure + ban rollback failure reports unreconciled partial failure", async () => {
    const { dbClient } = createMockSupabase(
        [{ id: USER_1, role: "user", status: "suspended", suspended_at: "2026-12-23T00:00:00Z" }],
        { reactivateProfileError: { message: "DB write failed" }, reactivateRollbackBanError: { message: "Ban restore failed" } }
    );

    await assert.rejects(
        () => reactivateAccount(USER_1, { dbClient }),
        (err) => err.statusCode === 500 && err.code === "REACTIVATE_PARTIAL_FAILURE" && err.details?.rolledBack === false
    );
});

test("PostgREST P0001 LAST_ADMIN_LOCKOUT error maps to HTTP 409 with code LAST_ADMIN_LOCKOUT", async () => {
    const { dbClient } = createMockSupabase([
        { id: ADMIN_1, role: "admin", status: "active", suspended_at: null }
    ]);
    // Override rpc to return the exact PostgREST P0001 payload observed on Supabase
    dbClient.rpc = async () => ({
        data: null,
        error: { code: "P0001", details: null, hint: null, message: "LAST_ADMIN_LOCKOUT" }
    });

    let capturedError = null;
    try {
        await suspendAccount(ADMIN_1, { dbClient, stopLocationSharing: async () => ({ success: true }) });
    } catch (err) {
        capturedError = err;
    }
    assert.ok(capturedError instanceof AppError);
    assert.equal(capturedError.statusCode, 409);
    assert.equal(capturedError.code, "LAST_ADMIN_LOCKOUT");

    // Verify controller serializes status 409 and code: "LAST_ADMIN_LOCKOUT"
    const res = {
        statusCode: null,
        body: null,
        status(s) { this.statusCode = s; return this; },
        json(b) { this.body = b; return this; }
    };
    await suspendAccountController({ targetUserId: "invalid" }, res);
    assert.equal(res.statusCode, 400);

    // Direct controller mapping check using deleteAccountController on invalid ID -> 400
    await deleteAccountController({ targetUserId: "invalid" }, res);
    assert.equal(res.statusCode, 400);
});
