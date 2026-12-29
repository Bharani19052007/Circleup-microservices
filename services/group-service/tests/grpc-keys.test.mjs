import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { devNull } from "node:os";

process.env.DOTENV_CONFIG_PATH ||= devNull;

import {
    DEPRECATED_AUTH_KEY_ALIAS,
    DIRECTIONAL_KEY_NAMES,
    assertDistinctHexKey,
    findReusedKeyName,
    isValidHexKey,
    resolveAuthToGroupKey,
    verifyHexKey
} from "../src/grpc/grpc.keys.js";

const key = () => randomBytes(32).toString("hex");

function freshEnv() {
    return Object.fromEntries(DIRECTIONAL_KEY_NAMES.map((name) => [name, key()]));
}

test("grpc.keys helpers validate format, constant-time equality, and uniqueness", () => {
    const k1 = key();
    const k2 = key();

    assert.equal(isValidHexKey(k1), true);
    assert.equal(isValidHexKey(k1.toUpperCase()), true);
    assert.equal(isValidHexKey(""), false);
    assert.equal(isValidHexKey("g".repeat(64)), false);
    assert.equal(isValidHexKey(k1.slice(0, 62)), false);
    assert.equal(isValidHexKey(" " + k1), false);
    assert.equal(isValidHexKey(null), false);

    assert.equal(verifyHexKey(k1, k1.toUpperCase()), true);
    assert.equal(verifyHexKey(k1, k2), false);
    assert.equal(verifyHexKey("bad", k1), false);

    const env = freshEnv();
    assert.equal(findReusedKeyName("MEDIA_SERVICE_GRPC_KEY", env.MEDIA_SERVICE_GRPC_KEY, env), null);
    assert.equal(
        findReusedKeyName("MEDIA_SERVICE_GRPC_KEY", env.GROUP_TO_LOCATION_GRPC_KEY.toUpperCase(), env),
        "GROUP_TO_LOCATION_GRPC_KEY"
    );

    assert.equal(assertDistinctHexKey("LOCATION_SERVICE_GRPC_KEY", undefined, { env }), null);
    assert.throws(
        () => assertDistinctHexKey("MEDIA_SERVICE_GRPC_KEY", undefined, { required: true, env }),
        /MEDIA_SERVICE_GRPC_KEY must be a distinct 64-character hex key/
    );
    assert.throws(
        () => assertDistinctHexKey("MEDIA_SERVICE_GRPC_KEY", env.GROUP_TO_MEDIA_GRPC_KEY, { required: true, env }),
        /MEDIA_SERVICE_GRPC_KEY must be a distinct 64-character hex key/
    );
});

test("resolveAuthToGroupKey handles primary key, deprecated alias, matching pair, and conflicts", () => {
    const k1 = key();
    const k2 = key();

    assert.deepEqual(resolveAuthToGroupKey({}), { value: undefined, source: null, deprecated: false });
    assert.deepEqual(resolveAuthToGroupKey({ AUTH_TO_GROUP_GRPC_KEY: k1 }), {
        value: k1, source: "AUTH_TO_GROUP_GRPC_KEY", deprecated: false
    });
    assert.deepEqual(resolveAuthToGroupKey({ [DEPRECATED_AUTH_KEY_ALIAS]: k1 }), {
        value: k1, source: DEPRECATED_AUTH_KEY_ALIAS, deprecated: true
    });
    assert.deepEqual(resolveAuthToGroupKey({
        AUTH_TO_GROUP_GRPC_KEY: k1,
        [DEPRECATED_AUTH_KEY_ALIAS]: k1.toUpperCase()
    }), {
        value: k1, source: "AUTH_TO_GROUP_GRPC_KEY", deprecated: false
    });

    assert.throws(
        () => resolveAuthToGroupKey({
            AUTH_TO_GROUP_GRPC_KEY: k1,
            [DEPRECATED_AUTH_KEY_ALIAS]: k2
        }),
        /conflict/
    );
    assert.throws(
        () => resolveAuthToGroupKey({
            AUTH_TO_GROUP_GRPC_KEY: k1,
            [DEPRECATED_AUTH_KEY_ALIAS]: "bad-key"
        }),
        /AUTH_TO_GROUP_GRPC_KEY must be a distinct 64-character hex key/
    );

    const env = { ...freshEnv(), [DEPRECATED_AUTH_KEY_ALIAS]: k1 };
    env.AUTH_TO_GROUP_GRPC_KEY = k1.toUpperCase();
    assert.equal(findReusedKeyName("AUTH_TO_GROUP_GRPC_KEY", env.AUTH_TO_GROUP_GRPC_KEY, env), null);
    assert.equal(findReusedKeyName("GROUP_TO_AUTH_GRPC_KEY", k1, env), "AUTH_TO_GROUP_GRPC_KEY");

    const aliasOnly = freshEnv();
    delete aliasOnly.AUTH_TO_GROUP_GRPC_KEY;
    aliasOnly[DEPRECATED_AUTH_KEY_ALIAS] = k1;
    assert.equal(findReusedKeyName("GROUP_TO_AUTH_GRPC_KEY", k1, aliasOnly), DEPRECATED_AUTH_KEY_ALIAS);
});

test("grpc.auth rejects missing, malformed, conflicting, and reused MEDIA/LOCATION/AUTH keys", async () => {
    const saved = { ...process.env };
    const origWarn = console.warn;
    try {
        delete process.env[DEPRECATED_AUTH_KEY_ALIAS];
        Object.assign(process.env, {
            SUPABASE_URL: "http://127.0.0.1:1",
            AUTH_SUPABASE_URL: "http://127.0.0.1:1",
            SUPABASE_SECRET_KEY: key(),
            AUTH_SUPABASE_PUBLISHABLE_KEY: key(),
            SUPABASE_SCHEMA: "group_service",
            ...freshEnv()
        });

        for (const target of ["MEDIA_SERVICE_GRPC_KEY", "LOCATION_SERVICE_GRPC_KEY", "AUTH_TO_GROUP_GRPC_KEY"]) {
            const orig = process.env[target];
            try {
                for (const other of DIRECTIONAL_KEY_NAMES) {
                    if (other === target) continue;
                    process.env[target] = process.env[other].toUpperCase();
                    await assert.rejects(
                        import(`../src/grpc/grpc.auth.js?dup=${randomUUID()}`),
                        new RegExp(`(${target}|${other}) must be a distinct 64-character hex key`)
                    );
                }
                process.env[target] = "not-hex";
                await assert.rejects(
                    import(`../src/grpc/grpc.auth.js?bad=${randomUUID()}`),
                    new RegExp(`${target} must be a distinct 64-character hex key`)
                );
            } finally {
                process.env[target] = orig;
            }
        }

        // Deprecated alias alone works and emits a safe deprecation warning
        const warnings = [];
        console.warn = (...args) => warnings.push(args.join(" "));
        const savedPrimary = process.env.AUTH_TO_GROUP_GRPC_KEY;
        const aliasVal = key();
        delete process.env.AUTH_TO_GROUP_GRPC_KEY;
        process.env[DEPRECATED_AUTH_KEY_ALIAS] = aliasVal;
        const aliasMod = await import(`../src/grpc/grpc.auth.js?aliasOnly=${randomUUID()}`);
        assert.equal(typeof aliasMod.authenticateCall, "function");
        assert.ok(warnings.some((w) => w.includes("AUTH_SERVICE_GRPC_KEY is deprecated")));
        assert.ok(!warnings.join(" ").includes(aliasVal));

        // Conflicting primary and alias fail closed
        process.env.AUTH_TO_GROUP_GRPC_KEY = key();
        await assert.rejects(
            import(`../src/grpc/grpc.auth.js?conflict=${randomUUID()}`),
            /conflict/
        );

        // Matching primary and alias succeed as one logical credential
        process.env.AUTH_TO_GROUP_GRPC_KEY = aliasVal.toUpperCase();
        const matchMod = await import(`../src/grpc/grpc.auth.js?match=${randomUUID()}`);
        assert.equal(typeof matchMod.authenticateCall, "function");

        process.env.AUTH_TO_GROUP_GRPC_KEY = savedPrimary;
        delete process.env[DEPRECATED_AUTH_KEY_ALIAS];

        delete process.env.MEDIA_SERVICE_GRPC_KEY;
        await assert.rejects(
            import(`../src/grpc/grpc.auth.js?missingMedia=${randomUUID()}`),
            /MEDIA_SERVICE_GRPC_KEY must be a distinct 64-character hex key/
        );
    } finally {
        console.warn = origWarn;
        for (const k of Object.keys(process.env)) {
            if (!(k in saved)) delete process.env[k];
        }
        Object.assign(process.env, saved);
    }
});

test("location.client rejects missing, malformed, reused keys (incl. alias) and malformed JWTs", async () => {
    const saved = { ...process.env };
    const groupId = randomUUID();
    const userId = randomUUID();
    try {
        delete process.env[DEPRECATED_AUTH_KEY_ALIAS];
        Object.assign(process.env, freshEnv());
        const locationClient = await import("../src/grpc/location.client.js");

        delete process.env.GROUP_TO_LOCATION_GRPC_KEY;
        await assert.rejects(
            locationClient.stopMemberLocation(groupId, userId),
            /64-character hexadecimal key/
        );

        process.env.GROUP_TO_LOCATION_GRPC_KEY = "short-key";
        await assert.rejects(
            locationClient.deleteGroupLocationData(groupId),
            /64-character hexadecimal key/
        );

        for (const other of DIRECTIONAL_KEY_NAMES) {
            if (other === "GROUP_TO_LOCATION_GRPC_KEY") continue;
            process.env.GROUP_TO_LOCATION_GRPC_KEY = process.env[other].toUpperCase();
            await assert.rejects(
                locationClient.stopMemberLocation(groupId, userId),
                /Use distinct service keys/
            );
        }

        const aliasOnlyKey = key();
        delete process.env.AUTH_TO_GROUP_GRPC_KEY;
        process.env[DEPRECATED_AUTH_KEY_ALIAS] = aliasOnlyKey;
        process.env.GROUP_TO_LOCATION_GRPC_KEY = aliasOnlyKey;
        await assert.rejects(
            locationClient.stopMemberLocation(groupId, userId),
            /Use distinct service keys/
        );

        process.env.GROUP_TO_LOCATION_GRPC_KEY = key();
        await assert.rejects(
            locationClient.getGroupPins(groupId, userId, "bad token"),
            /User JWT is required/
        );
        await assert.rejects(
            locationClient.getGroupLiveLocations(groupId, userId, "tok1,tok2"),
            /User JWT is required/
        );
    } finally {
        for (const k of Object.keys(process.env)) {
            if (!(k in saved)) delete process.env[k];
        }
        Object.assign(process.env, saved);
    }
});

test("peer.client rejects reused GROUP_TO_MEDIA_GRPC_KEY and GROUP_TO_AUTH_GRPC_KEY across all directional keys", async () => {
    const saved = { ...process.env };
    const groupId = randomUUID();
    const userId = randomUUID();
    try {
        delete process.env[DEPRECATED_AUTH_KEY_ALIAS];
        Object.assign(process.env, freshEnv());
        const { callPeer } = await import("../src/grpc/peer.client.js");

        for (const other of DIRECTIONAL_KEY_NAMES) {
            if (other === "GROUP_TO_MEDIA_GRPC_KEY") continue;
            process.env.GROUP_TO_MEDIA_GRPC_KEY = process.env[other].toUpperCase();
            await assert.rejects(
                callPeer("MEDIA", "getGroupMediaSummary", { group_id: groupId }),
                /Use distinct service keys/
            );
        }

        const aliasKey = key();
        delete process.env.AUTH_TO_GROUP_GRPC_KEY;
        process.env[DEPRECATED_AUTH_KEY_ALIAS] = aliasKey;
        process.env.GROUP_TO_AUTH_GRPC_KEY = aliasKey.toUpperCase();
        await assert.rejects(
            callPeer("AUTH", "getUserProfile", { user_id: userId }),
            /Use distinct service keys/
        );
    } finally {
        for (const k of Object.keys(process.env)) {
            if (!(k in saved)) delete process.env[k];
        }
        Object.assign(process.env, saved);
    }
});
