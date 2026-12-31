import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { getPool, withServiceTransaction } from "../config/db.js";

// Single-process invalidation channel ONLY. Multi-replica deployments and the future
// Notification Service must consume payment_service.payment_event_outbox durably
// with per-consumer cursors deduplicating on event.id.
const changes = new EventEmitter();
const revisions = new Map();
const recent = new Set();
const boot = randomUUID();

export function currentRevision(groupId) {
    return revisions.get(groupId) ?? boot;
}

export const localSink = {
    async publish(event) {
        if (recent.has(event.id)) return;
        recent.add(event.id);
        if (recent.size > 10_000) recent.delete(recent.values().next().value);
        revisions.set(event.group_id, event.id);
        changes.emit(event.group_id, event.id);
    }
};

export function waitForChange(groupId, since, res) {
    if (since !== currentRevision(groupId)) return Promise.resolve(currentRevision(groupId));
    return new Promise((resolve) => {
        function finish() {
            clearTimeout(timer);
            changes.off(groupId, finish);
            res.off("close", finish);
            resolve(currentRevision(groupId));
        }
        const timer = setTimeout(finish, 20_000);
        changes.once(groupId, finish);
        res.once("close", finish);
    });
}

export function computePollDelayMs({
    drained = 0,
    idleSteps = 0,
    errorSteps = 0,
    baseIdleMs = 1000,
    maxIdleMs = 10_000,
    baseErrorMs = 2000,
    maxErrorMs = 30_000,
    random = Math.random
} = {}) {
    let raw;
    if (errorSteps > 0) {
        raw = Math.min(maxErrorMs, baseErrorMs * (2 ** Math.min(errorSteps - 1, 6)));
    } else if (drained > 0) {
        raw = baseIdleMs;
    } else {
        raw = Math.min(maxIdleMs, baseIdleMs * (2 ** Math.min(idleSteps, 5)));
    }
    const factor = 0.8 + (random() * 0.4); // ±20% jitter
    return Math.max(50, Math.round(raw * factor));
}

export function createDispatcher({
    pool,
    sink = localSink,
    baseIdleMs = Number(process.env.PAYMENT_OUTBOX_BASE_IDLE_MS || 1000),
    maxIdleMs = Number(process.env.PAYMENT_OUTBOX_MAX_IDLE_MS || 10_000),
    baseErrorMs = Number(process.env.PAYMENT_OUTBOX_BASE_ERROR_MS || 2000),
    maxErrorMs = Number(process.env.PAYMENT_OUTBOX_MAX_ERROR_MS || 30_000)
} = {}) {
    const query = (sql, params) => withServiceTransaction(pool ?? getPool(), (client) => client.query(sql, params));

    async function drain() {
        const { rows } = await query(
            `WITH picked AS (
                SELECT id FROM payment_service.payment_event_outbox
                WHERE (status = 'pending' AND next_attempt_at <= now())
                   OR (status = 'leased' AND lease_expires_at <= now())
                ORDER BY created_at, id
                LIMIT 25
                FOR UPDATE SKIP LOCKED
            )
            UPDATE payment_service.payment_event_outbox o
            SET status = 'leased',
                lease_token = gen_random_uuid(),
                lease_expires_at = now() + interval '30 seconds',
                attempts = attempts + 1
            FROM picked
            WHERE picked.id = o.id
            RETURNING o.*`
        );

        for (const row of rows) {
            let status = "delivered";
            try {
                await sink.publish({
                    id: row.id,
                    group_id: row.group_id,
                    type: row.event_type,
                    payload: row.payload,
                    createdAt: row.created_at
                });
            } catch {
                status = row.attempts >= 8 ? "failed" : "pending";
            }
            await query(
                `UPDATE payment_service.payment_event_outbox
                 SET status = $3,
                     lease_token = NULL,
                     lease_expires_at = NULL,
                     delivered_at = CASE WHEN $3 = 'delivered' THEN now() END,
                     last_error = CASE WHEN $3 <> 'delivered' THEN 'DELIVERY_FAILED' END,
                     next_attempt_at = now() + make_interval(secs => $4)
                 WHERE id = $1 AND lease_token = $2 AND status = 'leased' AND lease_expires_at > now()`,
                [row.id, row.lease_token, status, Math.min(300, 2 ** row.attempts)]
            );
        }
        return rows.length;
    }

    let timer = null;
    let running = null;
    let stopped = false;
    let idleSteps = 0;
    let errorSteps = 0;

    function schedule(delayMs) {
        if (stopped) return;
        timer = setTimeout(tick, delayMs);
        if (typeof timer.unref === "function") timer.unref();
    }

    function tick() {
        if (stopped) return;
        running ??= drain()
            .then((drained) => {
                errorSteps = 0;
                idleSteps = drained > 0 ? 0 : Math.min(idleSteps + 1, 5);
                return computePollDelayMs({ drained, idleSteps, errorSteps: 0, baseIdleMs, maxIdleMs, baseErrorMs, maxErrorMs });
            })
            .catch(() => {
                errorSteps = Math.min(errorSteps + 1, 6);
                idleSteps = 0;
                console.warn("Payment outbox poll deferred");
                return computePollDelayMs({ drained: 0, idleSteps: 0, errorSteps, baseIdleMs, maxIdleMs, baseErrorMs, maxErrorMs });
            })
            .then((nextDelay) => {
                running = null;
                schedule(nextDelay);
            });
    }

    return {
        drain,
        start() {
            if (!stopped && (timer || running)) return;
            stopped = false;
            tick();
        },
        async stop() {
            stopped = true;
            clearTimeout(timer);
            timer = null;
            if (running) await running;
        }
    };
}
