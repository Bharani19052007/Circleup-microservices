import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { STORAGE_LIMIT_BYTES } from "../../media-service/src/config/storageConfig.js";

process.env.SUPABASE_URL = "http://127.0.0.1:1";
process.env.SUPABASE_SECRET_KEY = randomUUID();
process.env.SUPABASE_SCHEMA = "group_service";
const { storageSummary } = await import("../src/services/groupSettings.service.js");
const id = randomUUID();
const missing = { group_id: id, usage_available: false, used_bytes: null, limit_bytes: null };
const unavailable = { statusCode: 503, message: "Storage information unavailable" };

test("missing database meter uses Media bytes and the actual upload cap", async () => {
    const data = await storageSummary(id, missing, async (groupId, options) => {
        assert.equal(groupId, id);
        assert.equal(options.maxAttempts, 1);
        return { group_id: id, total_bytes: "379" };
    });
    assert.deepEqual(data, {
        group_id: id, usage_available: true, used_bytes: 379, limit_bytes: STORAGE_LIMIT_BYTES,
        available_bytes: STORAGE_LIMIT_BYTES - 379, over_limit: false
    });
});

test("exhaustion, zero quota and overage never produce negative headroom", async () => {
    for (const [used, limit] of [[0, 0], [10, 10], [11, 10], [379, 0]]) {
        const data = await storageSummary(id, {
            ...missing, usage_available: true, used_bytes: used, limit_bytes: limit
        }, assert.fail);
        assert.equal(data.available_bytes, 0);
        assert.equal(data.over_limit, used > limit);
    }
});

test("unavailable, malformed and cross-group data fail closed", async () => {
    await assert.rejects(storageSummary(id, null, assert.fail), unavailable);
    await assert.rejects(storageSummary(id, missing, async () => { throw Error("private"); }), unavailable);
    await assert.rejects(storageSummary(id, missing, async () => ({ group_id: randomUUID(), total_bytes: 0 })), unavailable);
    for (const total_bytes of [null, -1, "", "9007199254740992", false]) {
        await assert.rejects(storageSummary(id, missing, async () => ({ group_id: id, total_bytes })), unavailable);
    }
});
