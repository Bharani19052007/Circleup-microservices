import 'dotenv/config';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import supabase from '../config/supabase.js';
import { deleteGroupLocationData, stopMemberLocation, closeLocationClient } from '../grpc/location.client.js';
import { assertDistinctHexKey } from '../grpc/grpc.keys.js';

const SUPPORTED_OPERATIONS = new Set(['StopMemberLocation', 'DeleteGroupLocationData']);
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingRpcError(error) {
    return error?.code === 'PGRST202' || error?.code === '42883';
}

export async function processCleanupJob(job, deps = {}) {
    const rpcFn = deps.rpc;
    const stopMember = deps.stopMemberLocation ?? stopMemberLocation;
    const deleteGroup = deps.deleteGroupLocationData ?? deleteGroupLocationData;
    const logger = deps.logger ?? console;

    if (!SUPPORTED_OPERATIONS.has(job?.operation)) {
        logger.warn('Unsupported location cleanup operation', job?.id);
        try {
            const reviewed = await rpcFn('review_location_cleanup', {
                p_id: job.id,
                p_lease: job.lease_token,
                p_reason: 'unsupported_operation'
            });
            const status = reviewed ? 'review' : 'lease lost';
            logger.log(job.id, status);
            return status;
        } catch (err) {
            if (!isMissingRpcError(err)) {
                throw err;
            }
            logger.warn('review_location_cleanup RPC not installed; apply migration 015_location_cleanup_review.sql');
            const saved = await rpcFn('finish_location_cleanup', {
                p_id: job.id,
                p_lease: job.lease_token,
                p_ok: false
            });
            const status = !saved ? 'lease lost' : job.attempts >= 8 ? 'failed' : 'retry scheduled';
            logger.log(job.id, status);
            return status;
        }
    }
    if (job.operation === 'StopMemberLocation') {
        const rawMembershipId = typeof job?.membership_id === 'string' ? job.membership_id.trim() : '';
        const isInvalidMembershipId = Boolean(rawMembershipId) && !UUID_REGEX.test(rawMembershipId);
        if (!rawMembershipId || isInvalidMembershipId) {
            const reason = !rawMembershipId ? 'missing_membership_id' : 'invalid_membership_id';
            logger.warn(`Invalid membership_id (${reason}) for StopMemberLocation job`, job?.id);
            try {
                const reviewed = await rpcFn('review_location_cleanup', {
                    p_id: job.id,
                    p_lease: job.lease_token,
                    p_reason: reason
                });
                const status = reviewed ? 'review' : 'lease lost';
                logger.log(job.id, status);
                return status;
            } catch (err) {
                if (!isMissingRpcError(err)) {
                    throw err;
                }
                logger.warn('review_location_cleanup RPC not installed; apply migration 015_location_cleanup_review.sql');
                const saved = await rpcFn('finish_location_cleanup', {
                    p_id: job.id,
                    p_lease: job.lease_token,
                    p_ok: false
                });
                const status = !saved ? 'lease lost' : job.attempts >= 8 ? 'failed' : 'retry scheduled';
                logger.log(job.id, status);
                return status;
            }
        }
    }

    let ok = false;
    try {
        let result;
        if (job.operation === 'StopMemberLocation') {
            result = await stopMember(job.group_id, job.user_id, {
                membershipId: job.membership_id
            });
        } else {
            result = await deleteGroup(job.group_id);
        }
        ok = result?.success === true;
    } catch (err) {
        logger.warn('Location RPC failed', job.id, err?.code);
    }

    const saved = await rpcFn('finish_location_cleanup', {
        p_id: job.id,
        p_lease: job.lease_token,
        p_ok: ok
    });
    const status = !saved ? 'lease lost' : ok ? 'done' : job.attempts >= 8 ? 'failed' : 'retry scheduled';
    logger.log(job.id, status);
    return status;
}

async function runWorker() {
    const timeout = Number(process.env.LOCATION_GRPC_TIMEOUT_MS || 10000);
    if (!(timeout > 0 && timeout <= 30000)) {
        throw new Error('Check Location service key and timeout (1 to 30000 ms)');
    }
    assertDistinctHexKey('GROUP_TO_LOCATION_GRPC_KEY', process.env.GROUP_TO_LOCATION_GRPC_KEY, { required: true });

    let stopping = false;
    for (const signal of ['SIGINT', 'SIGTERM']) {
        process.on(signal, () => { stopping = true; });
    }

    async function rpc(name, args) {
        const { data, error } = await supabase.rpc(name, args).abortSignal(AbortSignal.timeout(8000));
        if (error) throw error;
        return data;
    }

    console.log('Location cleanup worker started');
    try {
        while (!stopping) {
            try {
                const [job] = await rpc('claim_location_cleanup', {});
                if (!job) {
                    await sleep(2000);
                    continue;
                }
                await processCleanupJob(job, { rpc });
            } catch (err) {
                console.error('Outbox database request failed', err?.code);
                await sleep(5000);
            }
        }
    } finally {
        closeLocationClient();
    }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
    await runWorker();
}
