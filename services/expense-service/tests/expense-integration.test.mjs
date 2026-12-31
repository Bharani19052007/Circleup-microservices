import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { checkGroupMemberships } from "../src/grpc/group.client.js";
import { validatePeerConfig } from "../src/utils/grpcUtils.js";
import { currentRevision, localSink, waitForChange } from "../src/services/outboxDispatcher.js";

test("batch forwards only the actor identity with a bounded participant list", async () => {
    const group = randomUUID(), actor = randomUUID(), peer = randomUUID();
    const client = { CheckGroupMemberships(req, metadata, options, done) {
        assert.deepEqual(req, { group_id: group, user_id: actor, member_ids: [peer] });
        assert.deepEqual(metadata.get("authorization"), ["Bearer fixture"]);
        done(null, { results: [{ user_id: peer, is_member: false }] });
    } };
    const opts = { bearerToken: "fixture", clientOverride: { client, serviceKey: "b".repeat(64) } };
    assert.deepEqual(await checkGroupMemberships(group, actor, [peer], opts), []);
    await assert.rejects(checkGroupMemberships(group, actor, Array(101).fill(peer), opts), { code: "INVALID_PARTICIPANT" });
    assert.throws(() => validatePeerConfig({ EXPENSE_TO_MEDIA_GRPC_KEY: "a".repeat(64),
        AUTH_TO_EXPENSE_GRPC_KEY: "A".repeat(64) }), /distinct/);
});

test("only the matching group watcher receives an opaque revision", async () => {
    const group = randomUUID(), other = randomUUID(), id = randomUUID();
    const previous = currentRevision(group);
    const pending = waitForChange(group, previous, new EventEmitter());
    await localSink.publish({ group_id: group, id, payload: { title: "private" } });
    assert.equal(await pending, id);
    assert.equal(currentRevision(other), previous);
});
