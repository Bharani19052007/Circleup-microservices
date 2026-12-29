import 'dotenv/config';
import { setTimeout as sleep } from 'node:timers/promises';
import supabase from '../config/supabase.js';
import { deleteGroupLocationData, stopMemberLocation, closeLocationClient } from '../grpc/location.client.js';
import { getLocationClient } from '../grpc/location.config.js';

const timeout = Number(process.env.LOCATION_GRPC_TIMEOUT_MS || 10000);
if (!(timeout > 0 && timeout <= 30000) || !process.env.GROUP_TO_LOCATION_GRPC_KEY?.trim()) {
    throw new Error('Check Location service key and timeout (1 to 30000 ms)');
}
const client = getLocationClient();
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
            let ok = false;
            try {
                let result;
                if (job.operation === 'StopMemberLocation') {
                    result = await stopMemberLocation(job.group_id, job.user_id);
                } else if (job.operation === 'DeleteGroupLocationData') {
                    result = await deleteGroupLocationData(job.group_id);
                }
                ok = result?.success === true;
            } catch (err) {
                console.warn('Location RPC failed', job.id, err.code);
            }
            const saved = await rpc('finish_location_cleanup', {
                p_id: job.id, p_lease: job.lease_token, p_ok: ok
            });
            console.log(job.id, !saved ? 'lease lost' : ok ? 'done' :
                job.attempts >= 8 ? 'failed' : 'retry scheduled');
        } catch (err) {
            console.error('Outbox database request failed', err?.code);
            await sleep(5000);
        }
    }
} finally {
    closeLocationClient();
}
