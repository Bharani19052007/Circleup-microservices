import * as repository from "../repositories/groupSettings.repository.js";
import { getGroupStorageUsage } from "../grpc/media.client.js";

// Media enforces this cap including thumbnails, even without a Group quota.
const mediaCap = 100 * 1024 * 1024;

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validId = value => typeof value === "string" && uuid.test(value);

export class SettingsError extends Error {
    constructor(status, message) {
        super(message);
        this.statusCode = status;
    }
}

function checkRequest(groupId, actorId) {
    if (!validId(actorId)) throw new SettingsError(401, "Authentication required");
    if (!validId(groupId)) throw new SettingsError(400, "Invalid group ID");
}

const errors = new Map([
    ["AUTHENTICATION_REQUIRED", [401, "Authentication required"]],
    ["INVALID_REQUEST", [400, "Invalid request"]],
    ["GROUP_NOT_FOUND", [404, "Group not found or access denied"]],
    ["GROUP_OWNER_REQUIRED", [403, "Only the current owner can transfer ownership"]],
    ["MEMBER_REQUIRED", [409, "Choose an existing group member"]],
    ["ALREADY_OWNER", [409, "This user already owns the group"]],
    ["OWNER_STATE_CONFLICT", [409, "Group ownership records are inconsistent"]],
    ["ADMIN_REQUIRED", [403, "Storage administrator access required"]],
    ["INVALID_LIMIT", [400, "Invalid storage limit"]]
]);

async function run(operation) {
    try {
        return await operation();
    } catch (error) {
        const mapped = errors.get(error.message);
        if (error.code === "P0001" && mapped) throw new SettingsError(...mapped);
        throw error;
    }
}

export function transferOwnership(groupId, actorId, body) {
    checkRequest(groupId, actorId);
    if (!validId(body?.new_owner_id)) throw new SettingsError(400, "Invalid new_owner_id");
    return run(() => repository.transferOwnership(groupId, actorId, body.new_owner_id));
}

export async function getStorage(groupId, actorId) {
    checkRequest(groupId, actorId);
    const storage = await run(() => repository.getStorage(groupId, actorId));
    return storageSummary(groupId, storage);
}

export async function storageSummary(groupId, storage, readUsage = getGroupStorageUsage) {
    if (storage?.group_id !== groupId.toLowerCase()) {
        throw new SettingsError(503, "Storage information unavailable");
    }
    let used = storage.used_bytes;
    if (!storage.usage_available || used == null) {
        try {
            const usage = await readUsage(groupId, { maxAttempts: 1 });
            if (usage.group_id !== storage.group_id) throw new Error("Group mismatch");
            used = usage.total_bytes;
        } catch {
            throw new SettingsError(503, "Storage information unavailable");
        }
    }
    const quota = storage.limit_bytes ?? mediaCap;
    if (![used, quota].every(value => /^(0|[1-9]\d*)$/.test(String(value)) &&
        ["number", "string"].includes(typeof value) && Number.isSafeInteger(Number(value)))) {
        throw new SettingsError(503, "Storage information unavailable");
    }
    const limit = Math.min(Number(quota), mediaCap);
    return {
        ...storage, usage_available: true, used_bytes: Number(used), limit_bytes: limit,
        available_bytes: Math.max(0, limit - Number(used)), over_limit: Number(used) > limit
    };
}

export function setLimit(groupId, actorId, body) {
    checkRequest(groupId, actorId);
    const bytes = body?.limit_bytes;
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
        throw new SettingsError(400, "limit_bytes must be a non-negative safe integer");
    }
    return run(() => repository.setLimit(groupId, actorId, bytes));
}
