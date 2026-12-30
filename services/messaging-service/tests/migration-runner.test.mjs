import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateUp } from '../src/config/migrate.js';

const versions = ['001_create_messaging_tables', '002_messaging_transactions'];
function mockPool(applied = [], failAt = '') {
    const calls = [];
    return {
        calls,
        async connect() {
            return {
                release() { calls.push('released'); },
                async query(sql, args) {
                    calls.push(args?.[0] ?? sql);
                    if (failAt && sql.includes(failAt)) throw new Error('injected failure');
                    return { rows: applied.map(version => ({ version })) };
                }
            };
        }
    };
}

test('up wraps both standalone files and ledger writes in one transaction', async () => {
    const pool = mockPool();
    assert.deepEqual(await migrateUp(pool), versions);
    const calls = pool.calls;
    assert.equal(calls[0], 'BEGIN');
    assert.deepEqual(calls.slice(-2), ['COMMIT', 'released']);
    assert.match(calls[calls.indexOf(versions[0]) - 1], /CREATE TABLE messaging_service.conversations/);
    assert.match(calls[calls.indexOf(versions[1]) - 1], /FUNCTION messaging_service.send_message_tx/);
    for (const sql of calls) assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT);/im);
    const replay = mockPool(versions);
    assert.deepEqual(await migrateUp(replay), []);
    assert.ok(!replay.calls.some(sql => sql.includes('send_message_tx')));
});

for (const failure of ['FUNCTION messaging_service.send_message_tx', 'INSERT INTO messaging_service.schema_migrations']) {
    test('rolls back on failure in ' + failure, async () => {
        const pool = mockPool([], failure);
        await assert.rejects(migrateUp(pool), /injected failure/);
        assert.deepEqual(pool.calls.slice(-2), ['ROLLBACK', 'released']);
        assert.ok(!pool.calls.includes('COMMIT'));
    });
}
