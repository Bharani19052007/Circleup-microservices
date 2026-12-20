import * as repository from "../repositories/groupSettings.repository.js";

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

export function getStorage(groupId, actorId) {
    checkRequest(groupId, actorId);
    return run(() => repository.getStorage(groupId, actorId));
}

export function setLimit(groupId, actorId, body) {
    checkRequest(groupId, actorId);
    const bytes = body?.limit_bytes;
    if (!Number.isSafeInteger(bytes) || bytes < 0) {
        throw new SettingsError(400, "limit_bytes must be a non-negative safe integer");
    }
    return run(() => repository.setLimit(groupId, actorId, bytes));
}
