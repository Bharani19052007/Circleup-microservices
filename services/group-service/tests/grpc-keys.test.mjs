import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

import {
    DIRECTIONAL_KEY_NAMES,
    assertDistinctHexKey,
    findReusedKeyName,
    isValidHexKey,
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

test("grpc.auth rejects missing, malformed, and reused MEDIA/LOCATION/AUTH keys", async () => {
    const saved = { ...process.env };
    try {
        Object.assign(process.env, {
            SUPABASE_URL: "http://127.0.0.1:1",
            AUTH_SUPABASE_URL: "http://127.0.0.1:1",
            SUPABASE_SECRET_KEY: key(),
            AUTH_SUPABASE_PUBLISHABLE_KEY: key(),
            SUPABASE_SCHEMA: "group_service",
            ...freshEnv()
        });

        for (const target of ["MEDIA_SERVICE_GRPC_KEY", "LOCATION_SERVICE_GRPC_KEY", "AUTH_SERVICE_GRPC_KEY"]) {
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

        delete process.env.MEDIA_SERVICE_GRPC_KEY;
        await assert.rejects(
            import(`../src/grpc/grpc.auth.js?missingMedia=${randomUUID()}`),
            /MEDIA_SERVICE_GRPC_KEY must be a distinct 64-character hex key/
        );
    } finally {
        for (const k of Object.keys(process.env)) {
            if (!(k in saved)) delete process.env[k];
        }
        Object.assign(process.env, saved);
    }
});

test("location.client rejects missing, malformed, reused keys and malformed JWTs", async () => {
    const saved = { ...process.env };
    const groupId = randomUUID();
    const userId = randomUUID();
    try {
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

test("peer.client rejects reused GROUP_TO_MEDIA_GRPC_KEY across all directional keys", async () => {
    const saved = { ...process.env };
    const groupId = randomUUID();
    try {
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
    } finally {
        for (const k of Object.keys(process.env)) {
            if (!(k in saved)) delete process.env[k];
        }
        Object.assign(process.env, saved);
    }
});
