import { getPool, withGroupTransaction, withServiceTransaction } from "../config/db.js";
import { createExpenseRepository } from "../repositories/expense.repository.js";
import { calculateExpenseSplit } from "./splitEngine.js";
import { computeGroupBalances } from "./balanceEngine.js";
import {
    checkGroupMemberships,
    checkMembership as defaultCheckMembership,
    checkFeatureEnabled as defaultCheckFeatureEnabled
} from "../grpc/group.client.js";
import { getGroupMedia as defaultGetGroupMedia } from "../grpc/media.client.js";
import {
    AppError,
    EXPENSE_CATEGORIES,
    MAX_DESCRIPTION_LENGTH,
    MAX_NOTES_LENGTH,
    MAX_PAGE_LIMIT,
    MAX_REASON_LENGTH,
    MAX_REFERENCE_LENGTH,
    SETTLEMENT_METHODS,
    normalizeCurrency,
    normalizeDate,
    normalizeUuid,
    parsePositiveMinor,
    sanitizeText
} from "../utils/errors.js";

function serializeExpense(row, participants = [], receipts = []) {
    if (!row) return null;
    return {
        id: row.id,
        groupId: row.group_id,
        createdBy: row.created_by,
        paidBy: row.paid_by,
        description: row.description,
        category: row.category,
        amountMinor: String(row.amount_minor),
        currency: String(row.currency).trim(),
        splitMethod: row.split_method,
        expenseDate: row.expense_date instanceof Date ? row.expense_date.toISOString().slice(0, 10) : String(row.expense_date).slice(0, 10),
        status: row.status,
        version: Number(row.version),
        clientExpenseId: row.client_expense_id,
        receiptMediaId: row.receipt_media_id || null,
        notes: row.notes || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        voidedAt: row.voided_at || null,
        voidedBy: row.voided_by || null,
        voidReason: row.void_reason || null,
        participants: participants.map((p) => ({
            id: p.id,
            userId: p.user_id,
            shareMinor: String(p.share_minor),
            percentageBps: p.percentage_bps,
            shareWeight: p.share_weight,
            isIncluded: Boolean(p.is_included)
        })),
        receipts: receipts.map((r) => ({
            id: r.id,
            mediaId: r.media_id,
            uploadedBy: r.uploaded_by,
            fileName: r.file_name,
            mimeType: r.mime_type,
            fileSizeBytes: String(r.file_size_bytes),
            createdAt: r.created_at
        }))
    };
}

function serializeSettlement(row) {
    if (!row) return null;
    return {
        id: row.id,
        groupId: row.group_id,
        fromUserId: row.from_user_id,
        toUserId: row.to_user_id,
        amountMinor: String(row.amount_minor),
        currency: String(row.currency).trim(),
        method: row.method,
        referenceNote: row.reference_note || null,
        status: row.status,
        createdBy: row.created_by,
        confirmedBy: row.confirmed_by || null,
        confirmedAt: row.confirmed_at || null,
        cancelledBy: row.cancelled_by || null,
        cancelledAt: row.cancelled_at || null,
        cancelReason: row.cancel_reason || null,
        clientSettlementId: row.client_settlement_id,
        version: Number(row.version),
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function parsePagination(query = {}) {
    const rawLimit = query.limit === undefined ? 25 : Number(query.limit);
    const rawOffset = query.offset === undefined ? 0 : Number(query.offset);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PAGE_LIMIT) {
        throw new AppError(400, "INVALID_PAGINATION", `limit must be an integer between 1 and ${MAX_PAGE_LIMIT}`);
    }
    if (!Number.isInteger(rawOffset) || rawOffset < 0) {
        throw new AppError(400, "INVALID_PAGINATION", "offset must be a non-negative integer");
    }
    return { limit: rawLimit, offset: rawOffset };
}

export function createExpenseService(deps = {}) {
    const pool = deps.pool ?? null;
    const resolvePool = () => pool ?? getPool();
    const repo = deps.repo ?? createExpenseRepository();
    const checkMembership = deps.checkMembership ?? defaultCheckMembership;
    const checkFeatureEnabled = deps.checkFeatureEnabled ?? defaultCheckFeatureEnabled;
    const getGroupMedia = deps.getGroupMedia ?? defaultGetGroupMedia;
    const batchCheck = deps.checkGroupMemberships ?? checkGroupMemberships;
    const defaultCurrency = deps.defaultCurrency ?? (process.env.EXPENSE_DEFAULT_CURRENCY || "INR");

    async function assertMember({ groupId, userId, token, requestId }) {
        const res = await checkMembership(groupId, userId, { bearerToken: token, requestId });
        if (!res?.isMember) {
            throw new AppError(403, "FORBIDDEN_GROUP_ACCESS", "You are not an active member of this group");
        }
        const feat = await checkFeatureEnabled(groupId, userId, "EXPENSE_SPLITTING", { bearerToken: token, requestId });
        if (feat?.enabled !== true) {
            throw new AppError(403, "FEATURE_DISABLED", "Expense splitting is disabled");
        }
        return res;
    }

    async function assertAllMembers({ actorId, groupId, userIds, token, requestId }) {
        const unique = [...new Set(userIds.map(id => normalizeUuid(id)))];
        const active = new Set(await batchCheck(groupId, actorId, unique, { bearerToken: token, requestId }));
        if (!unique.every(id => active.has(id))) {
            throw new AppError(400, "INVALID_PARTICIPANT", "All participants must be active group members");
        }
    }

    async function lookupEntityGroupId(finderFn, entityId, notFoundCode) {
        return withServiceTransaction(resolvePool(), async (client) => {
            const gid = await finderFn(client, entityId);
            if (!gid) {
                throw new AppError(404, notFoundCode, "Record not found");
            }
            return gid;
        });
    }

    function validateCategory(raw) {
        const val = (raw ?? "other").toString().trim().toLowerCase();
        if (!EXPENSE_CATEGORIES.includes(val)) {
            throw new AppError(400, "INVALID_CATEGORY", `category must be one of: ${EXPENSE_CATEGORIES.join(", ")}`);
        }
        return val;
    }

    return {
        async createExpense({ actorId, token, requestId, body }) {
            const groupId = normalizeUuid(body.groupId ?? body.group_id);
            const clientExpenseId = normalizeUuid(body.clientExpenseId ?? body.client_expense_id);
            const paidBy = normalizeUuid(body.paidBy ?? body.paid_by ?? actorId);
            const description = sanitizeText(body.description, { maxLen: MAX_DESCRIPTION_LENGTH, minLen: 1, fieldName: "description", required: true });
            const category = validateCategory(body.category);
            const currency = normalizeCurrency(body.currency, defaultCurrency);
            const amountMinor = parsePositiveMinor(body.amountMinor ?? body.amount_minor, "amountMinor");
            const splitMethod = String(body.splitMethod ?? body.split_method ?? "").trim().toLowerCase();
            const expenseDate = normalizeDate(body.expenseDate ?? body.expense_date ?? new Date().toISOString().slice(0, 10));
            const notes = sanitizeText(body.notes, { maxLen: MAX_NOTES_LENGTH, fieldName: "notes" });

            await assertMember({ groupId, userId: actorId, token, requestId });

            const splitRows = calculateExpenseSplit({
                amountMinor,
                splitMethod,
                participants: body.participants
            });

            await assertAllMembers({ actorId,
                groupId,
                userIds: [paidBy, ...splitRows.map((p) => p.userId)],
                token,
                requestId
            });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const existing = await repo.findExpenseByIdempotency(client, {
                    groupId,
                    createdBy: actorId,
                    clientExpenseId
                });
                if (existing) {
                    const parts = await repo.getParticipantsByExpenseIds(client, [existing.id]);
                    const receipts = await repo.getReceiptsByExpenseId(client, existing.id);
                    return { created: false, expense: serializeExpense(existing, parts, receipts) };
                }

                const inserted = await repo.insertExpense(client, {
                    groupId,
                    createdBy: actorId,
                    paidBy,
                    description,
                    category,
                    amountMinor: amountMinor.toString(),
                    currency,
                    splitMethod,
                    expenseDate,
                    clientExpenseId,
                    notes
                });
                const participants = await repo.replaceParticipants(client, {
                    expenseId: inserted.id,
                    groupId,
                    participants: splitRows
                });
                const expense = serializeExpense(inserted, participants, []);

                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "expense",
                    entityId: inserted.id,
                    action: "created",
                    actorId,
                    afterState: expense
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "expense.created",
                    payload: {
                        expenseId: inserted.id,
                        groupId,
                        description,
                        category,
                        amountMinor: amountMinor.toString(),
                        currency,
                        paidBy,
                        splitCount: participants.length
                    }
                });
                return { created: true, expense };
            });
        },

        async listGroupExpenses({ actorId, token, requestId, groupId: rawGroupId, query = {} }) {
            const groupId = normalizeUuid(rawGroupId);
            await assertMember({ groupId, userId: actorId, token, requestId });
            const { limit, offset } = parsePagination(query);

            const category = query.category ? validateCategory(query.category) : null;
            const payerId = query.payerId ? normalizeUuid(query.payerId) : null;
            const status = query.status ? String(query.status).trim().toLowerCase() : null;
            if (status && !["active", "voided"].includes(status)) {
                throw new AppError(400, "INVALID_STATUS", "status must be active or voided");
            }
            const currency = query.currency ? normalizeCurrency(query.currency, defaultCurrency) : null;
            const fromDate = query.fromDate ? normalizeDate(query.fromDate) : null;
            const toDate = query.toDate ? normalizeDate(query.toDate) : null;
            if (fromDate && toDate && fromDate > toDate) {
                throw new AppError(400, "INVALID_DATE_RANGE", "fromDate must be on or before toDate");
            }

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const { rows, total } = await repo.listExpenses(client, {
                    groupId,
                    category,
                    payerId,
                    status,
                    currency,
                    fromDate,
                    toDate,
                    limit,
                    offset
                });
                const parts = await repo.getParticipantsByExpenseIds(client, rows.map((r) => r.id));
                const byExp = new Map();
                for (const p of parts) {
                    if (!byExp.has(p.expense_id)) byExp.set(p.expense_id, []);
                    byExp.get(p.expense_id).push(p);
                }
                return {
                    items: rows.map((r) => serializeExpense(r, byExp.get(r.id) || [], [])),
                    total,
                    limit,
                    offset
                };
            });
        },

        async getExpenseDetails({ expectedGroupId, actorId, token, requestId, expenseId: rawExpenseId }) {
            const expenseId = normalizeUuid(rawExpenseId);
            const groupId = await lookupEntityGroupId(repo.findExpenseGroupId, expenseId, "EXPENSE_NOT_FOUND");
            if (expectedGroupId !== undefined && normalizeUuid(expectedGroupId) !== groupId) {
                throw new AppError(404, "EXPENSE_NOT_FOUND", "Expense not found");
            }
            await assertMember({ groupId, userId: actorId, token, requestId });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const row = await repo.getExpenseById(client, expenseId);
                if (!row) throw new AppError(404, "EXPENSE_NOT_FOUND", "Expense not found");
                const participants = await repo.getParticipantsByExpenseIds(client, [expenseId]);
                const receipts = await repo.getReceiptsByExpenseId(client, expenseId);
                const audit = await repo.getAuditByEntity(client, "expense", expenseId);
                return { ...serializeExpense(row, participants, receipts), audit };
            });
        },

        async updateExpense({ actorId, token, requestId, expenseId: rawExpenseId, body }) {
            const expenseId = normalizeUuid(rawExpenseId);
            const groupId = await lookupEntityGroupId(repo.findExpenseGroupId, expenseId, "EXPENSE_NOT_FOUND");
            const membership = await assertMember({ groupId, userId: actorId, token, requestId });

            const expectedVersion = Number(body.version);
            if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
                throw new AppError(400, "VERSION_REQUIRED", "Current integer version is required for editing");
            }

            const pre = await withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const row = await repo.getExpenseById(client, expenseId);
                if (!row) throw new AppError(404, "EXPENSE_NOT_FOUND", "Expense not found");
                const parts = await repo.getParticipantsByExpenseIds(client, [expenseId]);
                return { row, parts };
            });

            if (pre.row.status !== "active") {
                throw new AppError(409, "EXPENSE_VOIDED", "Voided expenses cannot be edited");
            }
            if (pre.row.created_by !== actorId && membership.role !== "OWNER") {
                throw new AppError(403, "FORBIDDEN", "Only the expense creator or group owner can edit this expense");
            }

            const paidBy = normalizeUuid(body.paidBy ?? body.paid_by ?? pre.row.paid_by);
            const description = body.description !== undefined
                ? sanitizeText(body.description, { maxLen: MAX_DESCRIPTION_LENGTH, minLen: 1, fieldName: "description", required: true })
                : pre.row.description;
            const category = body.category !== undefined ? validateCategory(body.category) : pre.row.category;
            const currency = body.currency !== undefined ? normalizeCurrency(body.currency, defaultCurrency) : String(pre.row.currency).trim();
            const amountMinor = body.amountMinor !== undefined || body.amount_minor !== undefined
                ? parsePositiveMinor(body.amountMinor ?? body.amount_minor, "amountMinor")
                : BigInt(pre.row.amount_minor);
            const splitMethod = body.splitMethod !== undefined || body.split_method !== undefined
                ? String(body.splitMethod ?? body.split_method).trim().toLowerCase()
                : pre.row.split_method;
            const expenseDate = body.expenseDate !== undefined || body.expense_date !== undefined
                ? normalizeDate(body.expenseDate ?? body.expense_date)
                : (pre.row.expense_date instanceof Date ? pre.row.expense_date.toISOString().slice(0, 10) : String(pre.row.expense_date).slice(0, 10));
            const notes = body.notes !== undefined
                ? sanitizeText(body.notes, { maxLen: MAX_NOTES_LENGTH, fieldName: "notes" })
                : pre.row.notes;

            const rawParticipants = body.participants ?? pre.parts.map((p) => ({
                userId: p.user_id,
                shareMinor: String(p.share_minor),
                percentageBps: p.percentage_bps,
                shareWeight: p.share_weight,
                isIncluded: p.is_included
            }));
            const splitRows = calculateExpenseSplit({ amountMinor, splitMethod, participants: rawParticipants });

            await assertAllMembers({ actorId,
                groupId,
                userIds: [paidBy, ...splitRows.map((p) => p.userId)],
                token,
                requestId
            });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const locked = await repo.getExpenseById(client, expenseId, { forUpdate: true });
                if (!locked) throw new AppError(404, "EXPENSE_NOT_FOUND", "Expense not found");
                if (locked.status !== "active") throw new AppError(409, "EXPENSE_VOIDED", "Voided expenses cannot be edited");
                if (Number(locked.version) !== expectedVersion) {
                    throw new AppError(409, "VERSION_CONFLICT", "Expense was modified by another request; reload and retry");
                }
                const beforeParts = await repo.getParticipantsByExpenseIds(client, [expenseId]);
                const beforeState = serializeExpense(locked, beforeParts, []);

                const updated = await repo.updateExpense(client, {
                    expenseId,
                    expectedVersion,
                    patch: {
                        description,
                        category,
                        paidBy,
                        amountMinor: amountMinor.toString(),
                        currency,
                        splitMethod,
                        expenseDate,
                        notes
                    }
                });
                if (!updated) throw new AppError(409, "VERSION_CONFLICT", "Expense update conflict");
                const newParts = await repo.replaceParticipants(client, { expenseId, groupId, participants: splitRows });
                const afterState = serializeExpense(updated, newParts, []);

                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "expense",
                    entityId: expenseId,
                    action: "updated",
                    actorId,
                    beforeState,
                    afterState
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "expense.updated",
                    payload: { expenseId, groupId, version: Number(updated.version), amountMinor: amountMinor.toString(), currency }
                });
                return afterState;
            });
        },

        async voidExpense({ actorId, token, requestId, expenseId: rawExpenseId, reason = null, version = null }) {
            const expenseId = normalizeUuid(rawExpenseId);
            const groupId = await lookupEntityGroupId(repo.findExpenseGroupId, expenseId, "EXPENSE_NOT_FOUND");
            const membership = await assertMember({ groupId, userId: actorId, token, requestId });
            const cleanReason = sanitizeText(reason, { maxLen: MAX_REASON_LENGTH, fieldName: "reason" });
            const expectedVersion = version === null || version === undefined ? null : Number(version);
            if (expectedVersion !== null && (!Number.isInteger(expectedVersion) || expectedVersion < 1)) {
                throw new AppError(400, "INVALID_VERSION", "version must be a positive integer");
            }

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const locked = await repo.getExpenseById(client, expenseId, { forUpdate: true });
                if (!locked) throw new AppError(404, "EXPENSE_NOT_FOUND", "Expense not found");
                if (locked.created_by !== actorId && membership.role !== "OWNER") {
                    throw new AppError(403, "FORBIDDEN", "Only the expense creator or group owner can void this expense");
                }
                if (locked.status === "voided") {
                    const parts = await repo.getParticipantsByExpenseIds(client, [expenseId]);
                    return serializeExpense(locked, parts, []);
                }
                const beforeParts = await repo.getParticipantsByExpenseIds(client, [expenseId]);
                const beforeState = serializeExpense(locked, beforeParts, []);
                const voided = await repo.voidExpense(client, { expenseId, expectedVersion, actorId, reason: cleanReason });
                if (!voided) throw new AppError(409, "VERSION_CONFLICT", "Expense was modified concurrently");
                const afterState = serializeExpense(voided, beforeParts, []);

                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "expense",
                    entityId: expenseId,
                    action: "voided",
                    actorId,
                    beforeState,
                    afterState
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "expense.voided",
                    payload: { expenseId, groupId, voidedBy: actorId, reason: cleanReason }
                });
                return afterState;
            });
        },

        async getCard({ actorId, token, requestId, groupId: rawGroup, kind, entityId }) {
            const groupId = normalizeUuid(rawGroup);
            const id = normalizeUuid(entityId);
            if (!["expense", "settlement"].includes(kind)) throw new AppError(400, "INVALID_CARD", "Invalid card");
            await assertMember({ groupId, userId: actorId, token, requestId });
            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async client => {
                const row = kind === "expense" ? await repo.getExpenseById(client, id) : await repo.getSettlementById(client, id);
                if (!row || row.group_id !== groupId) throw new AppError(404, "NOT_FOUND", "Card unavailable");
                return { id, groupId, kind, title: kind === "expense" ? row.description : "Manual settlement",
                    amountMinor: String(row.amount_minor), currency: row.currency.trim(), status: row.status };
            });
        },

        async authorizeEvents({ groupId, ...identity }) {
            await assertMember({ groupId: normalizeUuid(groupId), ...identity });
        },

        async removeReceipt({ actorId, token, requestId, expenseId: rawId, receiptId }) {
            const expenseId = normalizeUuid(rawId);
            const id = normalizeUuid(receiptId);
            const groupId = await lookupEntityGroupId(repo.findExpenseGroupId, expenseId, "EXPENSE_NOT_FOUND");
            const membership = await assertMember({ groupId, userId: actorId, token, requestId });
            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async client => {
                const exp = await repo.getExpenseById(client, expenseId, { forUpdate: true });
                if (exp?.status !== "active") throw new AppError(409, "EXPENSE_VOIDED", "Expense unavailable");
                const receipt = (await repo.getReceiptsByExpenseId(client, expenseId)).find(r => r.id === id);
                if (!receipt) throw new AppError(404, "RECEIPT_NOT_FOUND", "Receipt unavailable");
                if (receipt.uploaded_by !== actorId && membership.role !== "OWNER") {
                    throw new AppError(403, "FORBIDDEN", "Receipt removal denied");
                }
                await repo.removeReceipt(client, receipt, actorId);
                await repo.insertAuditLog(client, { groupId, entityType: "receipt", entityId: id,
                    action: "receipt_removed", actorId, beforeState: receipt });
                await repo.insertOutboxEvent(client, { groupId, eventType: "expense.receipt_removed",
                    payload: { groupId, expenseId, receiptId: id, mediaId: receipt.media_id } });
                return { id };
            });
        },

        async attachReceipt({ actorId, token, requestId, expenseId: rawExpenseId, body }) {
            const expenseId = normalizeUuid(rawExpenseId);
            const mediaId = normalizeUuid(body.mediaId ?? body.media_id);
            const groupId = await lookupEntityGroupId(repo.findExpenseGroupId, expenseId, "EXPENSE_NOT_FOUND");
            await assertMember({ groupId, userId: actorId, token, requestId });

            const mediaList = await getGroupMedia(groupId, { requestId });
            const matched = (Array.isArray(mediaList) ? mediaList : []).find(
                (m) => String(m?.media_id || "").toLowerCase() === mediaId
            );
            if (!matched) {
                throw new AppError(404, "RECEIPT_MEDIA_NOT_FOUND", "Media receipt does not exist in this group");
            }

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const exp = await repo.getExpenseById(client, expenseId, { forUpdate: true });
                if (!exp) throw new AppError(404, "EXPENSE_NOT_FOUND", "Expense not found");
                if (exp.status !== "active") throw new AppError(409, "EXPENSE_VOIDED", "Cannot attach receipt to a voided expense");

                const receipt = await repo.attachReceipt(client, {
                    expenseId,
                    groupId,
                    mediaId,
                    uploadedBy: actorId,
                    fileName: String(matched.file_name || "receipt").slice(0, 255),
                    mimeType: String(matched.mime_type || "application/octet-stream").slice(0, 100),
                    fileSizeBytes: String(matched.file_size || 1)
                });
                if (!receipt) throw new AppError(409, "RECEIPT_EXISTS", "Receipt already recorded");
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "receipt",
                    entityId: receipt.id,
                    action: "receipt_attached",
                    actorId,
                    afterState: receipt
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "expense.receipt_attached",
                    payload: { expenseId, groupId, mediaId }
                });
                return {
                    id: receipt.id,
                    expenseId: receipt.expense_id,
                    mediaId: receipt.media_id,
                    fileName: receipt.file_name,
                    mimeType: receipt.mime_type,
                    fileSizeBytes: String(receipt.file_size_bytes),
                    createdAt: receipt.created_at
                };
            });
        },

        async getGroupBalances({ actorId, token, requestId, groupId: rawGroupId, currency = null }) {
            const groupId = normalizeUuid(rawGroupId);
            await assertMember({ groupId, userId: actorId, token, requestId });
            const cur = currency ? normalizeCurrency(currency, defaultCurrency) : null;

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const data = await repo.loadAllActiveForBalances(client, groupId, cur);
                return {
                    groupId,
                    currencies: computeGroupBalances(data)
                };
            });
        },

        async getMyBalance({ actorId, token, requestId, groupId: rawGroupId, currency = null }) {
            const groupId = normalizeUuid(rawGroupId);
            await assertMember({ groupId, userId: actorId, token, requestId });
            const cur = currency ? normalizeCurrency(currency, defaultCurrency) : null;

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const data = await repo.loadAllActiveForBalances(client, groupId, cur);
                const buckets = computeGroupBalances(data);
                const summaries = buckets.map((b) => {
                    const me = b.members.find((m) => m.userId === actorId) || {
                        userId: actorId,
                        paidMinor: "0",
                        owedMinor: "0",
                        settledOutMinor: "0",
                        settledInMinor: "0",
                        pendingOutMinor: "0",
                        pendingInMinor: "0",
                        netMinor: "0"
                    };
                    const myTransfers = b.simplifiedSettlements.filter(
                        (s) => s.fromUserId === actorId || s.toUserId === actorId
                    );
                    return { currency: b.currency, balance: me, suggestedTransfers: myTransfers };
                });
                return { groupId, userId: actorId, currencies: summaries };
            });
        },

        async recordSettlement({ actorId, token, requestId, groupId: rawGroupId, body }) {
            const groupId = normalizeUuid(rawGroupId);
            await assertMember({ groupId, userId: actorId, token, requestId });

            const clientSettlementId = normalizeUuid(body.clientSettlementId ?? body.client_settlement_id);
            const fromUserId = normalizeUuid(body.fromUserId ?? body.from_user_id ?? actorId);
            const toUserId = normalizeUuid(body.toUserId ?? body.to_user_id);
            if (fromUserId === toUserId) {
                throw new AppError(400, "INVALID_SETTLEMENT_PARTIES", "Cannot settle a balance with yourself");
            }
            if (actorId !== fromUserId && actorId !== toUserId) {
                throw new AppError(403, "FORBIDDEN", "Only the payer or recipient may record this settlement");
            }
            const amountMinor = parsePositiveMinor(body.amountMinor ?? body.amount_minor, "amountMinor");
            const currency = normalizeCurrency(body.currency, defaultCurrency);
            const method = String(body.method ?? "manual").trim().toLowerCase();
            if (!SETTLEMENT_METHODS.includes(method)) {
                throw new AppError(400, "INVALID_METHOD", `method must be one of: ${SETTLEMENT_METHODS.join(", ")}`);
            }
            const referenceNote = sanitizeText(body.referenceNote ?? body.reference_note, {
                maxLen: MAX_REFERENCE_LENGTH,
                fieldName: "referenceNote"
            });

            await assertAllMembers({ actorId, groupId, userIds: [fromUserId, toUserId], token, requestId });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                // Serialize settlement checks per group to block concurrent over-settlement races.
                await repo.lockGroup(client, groupId);

                const existing = await repo.findSettlementByIdempotency(client, {
                    groupId,
                    createdBy: actorId,
                    clientSettlementId
                });
                if (existing) {
                    return { created: false, settlement: serializeSettlement(existing) };
                }

                const ledger = await repo.loadAllActiveForBalances(client, groupId, currency);
                const [bucket] = computeGroupBalances(ledger);
                const fromMember = bucket?.members.find((m) => m.userId === fromUserId);
                const toMember = bucket?.members.find((m) => m.userId === toUserId);

                // Effective balance accounts for already-pending settlements to prevent double/excessive settlement.
                const fromEffectiveNet = fromMember
                    ? BigInt(fromMember.netMinor) + BigInt(fromMember.pendingOutMinor) - BigInt(fromMember.pendingInMinor)
                    : 0n;
                const toEffectiveNet = toMember
                    ? BigInt(toMember.netMinor) + BigInt(toMember.pendingOutMinor) - BigInt(toMember.pendingInMinor)
                    : 0n;

                if (fromEffectiveNet >= 0n) {
                    throw new AppError(409, "NO_OUTSTANDING_DEBT", "Payer has no remaining unsettled debt in this currency");
                }
                if (toEffectiveNet <= 0n) {
                    throw new AppError(409, "NO_OUTSTANDING_CREDIT", "Recipient has no remaining unsettled credit in this currency");
                }
                const maxAllowed = (-fromEffectiveNet) < toEffectiveNet ? (-fromEffectiveNet) : toEffectiveNet;
                if (amountMinor > maxAllowed) {
                    throw new AppError(
                        409,
                        "EXCESSIVE_SETTLEMENT",
                        `Settlement exceeds remaining settleable amount (${maxAllowed.toString()} minor units)`
                    );
                }

                const row = await repo.insertSettlement(client, {
                    groupId,
                    fromUserId,
                    toUserId,
                    amountMinor: amountMinor.toString(),
                    currency,
                    method,
                    referenceNote,
                    createdBy: actorId,
                    clientSettlementId
                });
                const settlement = serializeSettlement(row);
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "settlement",
                    entityId: row.id,
                    action: "settlement_recorded",
                    actorId,
                    afterState: settlement
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "settlement.recorded",
                    payload: { settlementId: row.id, groupId, fromUserId, toUserId, amountMinor: amountMinor.toString(), currency }
                });
                return { created: true, settlement };
            });
        },

        async confirmSettlement({ actorId, token, requestId, settlementId: rawSettlementId }) {
            const settlementId = normalizeUuid(rawSettlementId);
            const groupId = await lookupEntityGroupId(repo.findSettlementGroupId, settlementId, "SETTLEMENT_NOT_FOUND");
            await assertMember({ groupId, userId: actorId, token, requestId });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const locked = await repo.getSettlementById(client, settlementId, { forUpdate: true });
                if (!locked) throw new AppError(404, "SETTLEMENT_NOT_FOUND", "Settlement not found");
                if (locked.to_user_id !== actorId) {
                    throw new AppError(403, "FORBIDDEN", "Only the settlement recipient may confirm receipt");
                }
                if (locked.status === "confirmed") {
                    return serializeSettlement(locked);
                }
                if (locked.status === "cancelled") {
                    throw new AppError(409, "SETTLEMENT_CANCELLED", "Cancelled settlements cannot be confirmed");
                }
                const beforeState = serializeSettlement(locked);
                const updated = await repo.confirmSettlement(client, { settlementId, confirmedBy: actorId });
                if (!updated) throw new AppError(409, "SETTLEMENT_CONFLICT", "Settlement state changed concurrently");
                const afterState = serializeSettlement(updated);
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "settlement",
                    entityId: settlementId,
                    action: "settlement_confirmed",
                    actorId,
                    beforeState,
                    afterState
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "settlement.confirmed",
                    payload: {
                        settlementId,
                        groupId,
                        fromUserId: updated.from_user_id,
                        toUserId: updated.to_user_id,
                        amountMinor: String(updated.amount_minor),
                        currency: String(updated.currency).trim()
                    }
                });
                return afterState;
            });
        },

        async cancelSettlement({ actorId, token, requestId, settlementId: rawSettlementId, reason = null }) {
            const settlementId = normalizeUuid(rawSettlementId);
            const groupId = await lookupEntityGroupId(repo.findSettlementGroupId, settlementId, "SETTLEMENT_NOT_FOUND");
            const membership = await assertMember({ groupId, userId: actorId, token, requestId });
            const cleanReason = sanitizeText(reason, { maxLen: MAX_REASON_LENGTH, fieldName: "reason" });

            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const locked = await repo.getSettlementById(client, settlementId, { forUpdate: true });
                if (!locked) throw new AppError(404, "SETTLEMENT_NOT_FOUND", "Settlement not found");
                if (
                    locked.created_by !== actorId &&
                    locked.from_user_id !== actorId &&
                    locked.to_user_id !== actorId &&
                    membership.role !== "OWNER"
                ) {
                    throw new AppError(403, "FORBIDDEN", "Not authorized to cancel this settlement");
                }
                if (locked.status === "confirmed") {
                    throw new AppError(409, "SETTLEMENT_IMMUTABLE", "Confirmed settlements cannot be cancelled");
                }
                if (locked.status === "cancelled") {
                    return serializeSettlement(locked);
                }
                const beforeState = serializeSettlement(locked);
                const updated = await repo.cancelSettlement(client, { settlementId, cancelledBy: actorId, reason: cleanReason });
                if (!updated) throw new AppError(409, "SETTLEMENT_CONFLICT", "Settlement state changed concurrently");
                const afterState = serializeSettlement(updated);
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "settlement",
                    entityId: settlementId,
                    action: "settlement_cancelled",
                    actorId,
                    beforeState,
                    afterState
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "settlement.cancelled",
                    payload: { settlementId, groupId, cancelledBy: actorId, reason: cleanReason }
                });
                return afterState;
            });
        },

        async listSettlements({ actorId, token, requestId, groupId: rawGroupId, query = {} }) {
            const groupId = normalizeUuid(rawGroupId);
            await assertMember({ groupId, userId: actorId, token, requestId });
            const { limit, offset } = parsePagination(query);
            const status = query.status ? String(query.status).trim().toLowerCase() : null;
            if (status && !["pending", "confirmed", "cancelled"].includes(status)) {
                throw new AppError(400, "INVALID_STATUS", "status must be pending, confirmed, or cancelled");
            }
            const currency = query.currency ? normalizeCurrency(query.currency, defaultCurrency) : null;
            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const { rows, total } = await repo.listSettlements(client, { groupId, status, currency, limit, offset });
                return { items: rows.map(serializeSettlement), total, limit, offset };
            });
        },

        async listGroupHistory({ actorId, token, requestId, groupId: rawGroupId, query = {} }) {
            const groupId = normalizeUuid(rawGroupId);
            await assertMember({ groupId, userId: actorId, token, requestId });
            const { limit, offset } = parsePagination(query);
            return withGroupTransaction(resolvePool(), { groupId, userId: actorId }, async (client) => {
                const { rows, total } = await repo.listGroupHistory(client, { groupId, limit, offset });
                return { items: rows, total, limit, offset };
            });
        },

        // Service-only gRPC handlers
        async getGroupSummaryForGrpc({ groupId, currency }) {
            const gid = normalizeUuid(groupId);
            const cur = normalizeCurrency(currency, defaultCurrency);
            return withServiceTransaction(resolvePool(), (client) => repo.getGroupSummaryForGrpc(client, { groupId: gid, currency: cur }));
        },

        async checkUserHasUnsettledBalanceForGrpc({ userId, groupId = null }) {
            const uid = normalizeUuid(userId);
            const gid = groupId ? normalizeUuid(groupId) : null;
            return withServiceTransaction(resolvePool(), async (client) => {
                const unsettledGroups = await repo.countUserUnsettledGroups(client, uid, gid);
                return { has_unsettled: unsettledGroups > 0, unsettled_groups_count: unsettledGroups };
            });
        },

        async handleAccountLifecycleEvent(req) {
            const eventId = normalizeUuid(req.event_id);
            const userId = normalizeUuid(req.user_id);
            const status = String(req.status || "").toUpperCase();
            if (!["ACTIVE", "SUSPENDED", "DELETED"].includes(status)) {
                throw new AppError(400, "INVALID_LIFECYCLE_STATUS", "Invalid account lifecycle status");
            }
            const ver = BigInt(req.account_version ?? 0);
            if (ver < 1n) {
                throw new AppError(400, "INVALID_ACCOUNT_VERSION", "account_version must be >= 1");
            }
            const occurredAt = req.occurred_at ? new Date(req.occurred_at) : null;
            if (!occurredAt || Number.isNaN(occurredAt.getTime())) {
                throw new AppError(400, "INVALID_OCCURRED_AT", "Invalid occurred_at timestamp");
            }
            return withServiceTransaction(resolvePool(), (client) =>
                repo.recordAccountLifecycleEvent(client, {
                    eventId,
                    userId,
                    status,
                    accountVersion: ver.toString(),
                    occurredAt: occurredAt.toISOString()
                })
            );
        },

        // Service-only Payment gRPC handlers (PAYMENT_TO_EXPENSE_GRPC_KEY)
        async confirmVerifiedPaymentSettlementForGrpc(req = {}) {
            const paymentTxId = normalizeUuid(req.payment_transaction_id);
            const groupId = normalizeUuid(req.group_id);
            const payerUserId = normalizeUuid(req.payer_user_id);
            const recipientUserId = normalizeUuid(req.recipient_user_id);
            const expenseSettlementId = req.expense_settlement_id ? normalizeUuid(req.expense_settlement_id) : null;
            if (payerUserId === recipientUserId) {
                throw new AppError(400, "INVALID_SETTLEMENT_PARTIES", "Payer and recipient must differ");
            }
            const amountMinor = parsePositiveMinor(req.amount_minor, "amount_minor");
            const currency = normalizeCurrency(req.currency, defaultCurrency);
            const provider = sanitizeText(req.provider, { maxLen: 64, required: true, fieldName: "provider" });
            const providerTxId = sanitizeText(req.provider_transaction_id, { maxLen: 128, required: true, fieldName: "provider_transaction_id" });
            const sandboxMode = Boolean(req.sandbox_mode);

            // Hard isolation: sandbox payments may only settle allowlisted synthetic fixture groups when explicitly enabled.
            if (sandboxMode) {
                const allowSandbox = (deps.allowSandboxSettlements ?? process.env.EXPENSE_ALLOW_SANDBOX_SETTLEMENTS ?? "false")
                    .toString().trim().toLowerCase() === "true";
                const rawAllowed = deps.sandboxAllowedGroupIds ?? process.env.EXPENSE_SANDBOX_ALLOWED_GROUP_IDS ?? "";
                const allowedSet = new Set(String(rawAllowed).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
                if (!allowSandbox || !allowedSet.has(groupId)) {
                    throw new AppError(403, "SANDBOX_SETTLEMENT_FORBIDDEN", "Sandbox payments cannot settle ordinary groups");
                }
            }

            const paymentSource = sandboxMode ? "simulated_sandbox" : "verified_provider";
            const method = sandboxMode ? "sandbox_payment" : "verified_provider_payment";

            return withServiceTransaction(resolvePool(), async (client) => {
                await repo.lockGroup(client, groupId);

                const existingByTx = await repo.findSettlementByExternalPaymentTxId(client, paymentTxId);
                if (existingByTx) {
                    if (
                        existingByTx.group_id !== groupId
                        || existingByTx.from_user_id !== payerUserId
                        || existingByTx.to_user_id !== recipientUserId
                        || BigInt(existingByTx.amount_minor) !== amountMinor
                        || String(existingByTx.currency).trim() !== currency
                    ) {
                        throw new AppError(409, "PAYMENT_TX_MISMATCH", "Payment transaction reference already bound to different settlement details");
                    }
                    return {
                        accepted: true,
                        duplicate: true,
                        settlement_id: existingByTx.id,
                        payment_source: existingByTx.payment_source || paymentSource,
                        sandbox_mode: Boolean(existingByTx.sandbox_mode)
                    };
                }

                let row;
                if (expenseSettlementId) {
                    const target = await repo.getSettlementById(client, expenseSettlementId, { forUpdate: true });
                    if (!target) throw new AppError(404, "SETTLEMENT_NOT_FOUND", "Referenced settlement not found");
                    if (
                        target.group_id !== groupId
                        || target.from_user_id !== payerUserId
                        || target.to_user_id !== recipientUserId
                        || BigInt(target.amount_minor) !== amountMinor
                        || String(target.currency).trim() !== currency
                    ) {
                        throw new AppError(409, "SETTLEMENT_MISMATCH", "Payment details do not match referenced settlement");
                    }
                    if (target.status === "cancelled") {
                        throw new AppError(409, "SETTLEMENT_CANCELLED", "Cannot confirm a cancelled settlement");
                    }
                    if (target.status === "confirmed") {
                        throw new AppError(409, "SETTLEMENT_ALREADY_CONFIRMED", "Settlement was already confirmed by another reference");
                    }
                    row = await repo.confirmPendingPaymentSettlement(client, {
                        settlementId: expenseSettlementId,
                        confirmedBy: recipientUserId,
                        method,
                        externalPaymentTxId: paymentTxId,
                        externalProviderTxId: providerTxId,
                        paymentSource,
                        sandboxMode
                    });
                } else {
                    const ledger = await repo.loadAllActiveForBalances(client, groupId, currency);
                    const [bucket] = computeGroupBalances(ledger);
                    const fromMember = bucket?.members.find((m) => m.userId === payerUserId);
                    const toMember = bucket?.members.find((m) => m.userId === recipientUserId);
                    const fromEff = fromMember
                        ? BigInt(fromMember.netMinor) + BigInt(fromMember.pendingOutMinor) - BigInt(fromMember.pendingInMinor)
                        : 0n;
                    const toEff = toMember
                        ? BigInt(toMember.netMinor) + BigInt(toMember.pendingOutMinor) - BigInt(toMember.pendingInMinor)
                        : 0n;
                    if (fromEff >= 0n || toEff <= 0n) {
                        throw new AppError(409, "NO_OUTSTANDING_BALANCE", "No remaining unsettled balance between payer and recipient");
                    }
                    const maxAllowed = (-fromEff) < toEff ? (-fromEff) : toEff;
                    if (amountMinor > maxAllowed) {
                        throw new AppError(409, "EXCESSIVE_SETTLEMENT", "Payment exceeds remaining settleable balance");
                    }
                    row = await repo.insertConfirmedPaymentSettlement(client, {
                        groupId,
                        fromUserId: payerUserId,
                        toUserId: recipientUserId,
                        amountMinor: amountMinor.toString(),
                        currency,
                        method,
                        referenceNote: `${provider}:${providerTxId}`.slice(0, 200),
                        createdBy: payerUserId,
                        confirmedBy: recipientUserId,
                        clientSettlementId: paymentTxId,
                        externalPaymentTxId: paymentTxId,
                        externalProviderTxId: providerTxId,
                        paymentSource,
                        sandboxMode
                    });
                }

                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "settlement",
                    entityId: row.id,
                    action: "settlement_payment_confirmed",
                    actorId: recipientUserId,
                    afterState: {
                        settlementId: row.id,
                        paymentTransactionId: paymentTxId,
                        providerTransactionId: providerTxId,
                        paymentSource,
                        sandboxMode
                    }
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "settlement.payment_confirmed",
                    payload: {
                        settlementId: row.id,
                        groupId,
                        paymentTransactionId: paymentTxId,
                        paymentSource,
                        sandboxMode
                    }
                });
                return {
                    accepted: true,
                    duplicate: false,
                    settlement_id: row.id,
                    payment_source: paymentSource,
                    sandbox_mode: sandboxMode
                };
            });
        },

        async recordPaymentRefundCompensationForGrpc(req = {}) {
            const refundId = normalizeUuid(req.refund_id);
            const paymentTxId = normalizeUuid(req.payment_transaction_id);
            const groupId = normalizeUuid(req.group_id);
            const expenseSettlementId = normalizeUuid(req.expense_settlement_id);
            const amountMinor = parsePositiveMinor(req.amount_minor, "amount_minor");
            const currency = normalizeCurrency(req.currency, defaultCurrency);
            const provider = sanitizeText(req.provider, { maxLen: 64, required: true, fieldName: "provider" });
            const providerRefundId = sanitizeText(req.provider_refund_id, { maxLen: 128, required: true, fieldName: "provider_refund_id" });
            const reason = sanitizeText(req.reason, { maxLen: 300, fieldName: "reason" });
            const sandboxMode = Boolean(req.sandbox_mode);

            return withServiceTransaction(resolvePool(), async (client) => {
                await repo.lockGroup(client, groupId);
                const dup = await repo.findRefundCompensationByRefundId(client, refundId);
                if (dup) {
                    return { accepted: true, duplicate: true, compensation_id: dup.id };
                }
                const settlement = await repo.getSettlementById(client, expenseSettlementId, { forUpdate: true });
                if (!settlement || settlement.group_id !== groupId) {
                    throw new AppError(404, "SETTLEMENT_NOT_FOUND", "Referenced settlement not found in group");
                }
                if (String(settlement.currency).trim() !== currency || amountMinor > BigInt(settlement.amount_minor)) {
                    throw new AppError(409, "REFUND_COMPENSATION_MISMATCH", "Refund exceeds or mismatches settlement");
                }
                const comp = await repo.insertRefundCompensation(client, {
                    refundId,
                    paymentTransactionId: paymentTxId,
                    groupId,
                    expenseSettlementId,
                    amountMinor: amountMinor.toString(),
                    currency,
                    provider,
                    providerRefundId,
                    reason,
                    sandboxMode
                });
                await repo.insertAuditLog(client, {
                    groupId,
                    entityType: "settlement",
                    entityId: expenseSettlementId,
                    action: "settlement_refund_compensated",
                    actorId: settlement.to_user_id,
                    afterState: {
                        compensationId: comp.id,
                        refundId,
                        paymentTransactionId: paymentTxId,
                        amountMinor: amountMinor.toString(),
                        currency,
                        sandboxMode
                    }
                });
                await repo.insertOutboxEvent(client, {
                    groupId,
                    eventType: "settlement.refund_compensated",
                    payload: { compensationId: comp.id, settlementId: expenseSettlementId, refundId, groupId, sandboxMode }
                });
                return { accepted: true, duplicate: false, compensation_id: comp.id };
            });
        }
    };
}
