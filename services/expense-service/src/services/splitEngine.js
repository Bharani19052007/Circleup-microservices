import {
    AppError,
    MAX_PARTICIPANTS,
    SPLIT_METHODS,
    normalizeUuid,
    parseNonNegativeMinor,
    parsePositiveMinor
} from "../utils/errors.js";

/**
 * Parse a decimal percentage (0..100, up to 2 decimal places) strictly using string math
 * into integer basis points (0..10000) — never floating-point multiplication.
 */
export function parsePercentageToBps(raw) {
    if (typeof raw === "number") {
        if (!Number.isFinite(raw)) {
            throw new AppError(400, "INVALID_PERCENTAGE", "Percentage must be a finite number");
        }
        raw = String(raw);
    }
    if (typeof raw !== "string") {
        throw new AppError(400, "INVALID_PERCENTAGE", "Percentage must be a numeric value");
    }
    const trimmed = raw.trim();
    const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(trimmed);
    if (!m) {
        throw new AppError(400, "INVALID_PERCENTAGE", "Percentage must be 0–100 with at most 2 decimals");
    }
    const whole = Number(m[1]);
    const frac = (m[2] || "").padEnd(2, "0");
    const bps = whole * 100 + Number(frac);
    if (bps < 0 || bps > 10_000) {
        throw new AppError(400, "INVALID_PERCENTAGE", "Percentage must be between 0 and 100");
    }
    return bps;
}

/**
 * Hamilton (Largest Remainder) allocation using pure BigInt math.
 * Tie-break is strictly lexicographic userId so output is 100% deterministic.
 * Guarantees SUM(shares) === totalMinor exactly.
 */
function allocateByWeights(totalMinor, items) {
    const totalWeight = items.reduce((acc, item) => acc + item.weight, 0n);
    if (totalWeight <= 0n) {
        throw new AppError(400, "INVALID_SPLIT", "Total split weight must be greater than zero");
    }

    const allocated = items.map((item) => {
        const numerator = totalMinor * item.weight;
        const base = numerator / totalWeight;
        const remainder = numerator % totalWeight;
        return { ...item, shareMinor: base, remainder };
    });

    const assigned = allocated.reduce((acc, item) => acc + item.shareMinor, 0n);
    let leftover = totalMinor - assigned;

    const order = [...allocated].sort((a, b) => {
        if (b.remainder !== a.remainder) {
            return b.remainder > a.remainder ? 1 : -1;
        }
        return a.userId.localeCompare(b.userId);
    });

    for (let i = 0; i < order.length && leftover > 0n; i += 1) {
        order[i].shareMinor += 1n;
        leftover -= 1n;
    }

    return allocated.sort((a, b) => a.userId.localeCompare(b.userId));
}

/**
 * Compute deterministic exact integer minor-unit participant shares.
 * Supports: 'equal', 'exact', 'percentage', 'shares'.
 * Guarantees:
 * - No duplicates, >= 1 participant, <= MAX_PARTICIPANTS
 * - Every share >= 0
 * - SUM(shareMinor) === amountMinor exactly
 */
export function calculateExpenseSplit({ amountMinor, splitMethod, participants }) {
    const total = parsePositiveMinor(amountMinor, "amountMinor");
    if (!SPLIT_METHODS.includes(splitMethod)) {
        throw new AppError(400, "INVALID_SPLIT_METHOD", `splitMethod must be one of: ${SPLIT_METHODS.join(", ")}`);
    }
    if (!Array.isArray(participants) || participants.length === 0) {
        throw new AppError(400, "INVALID_PARTICIPANTS", "At least one participant is required");
    }
    if (participants.length > MAX_PARTICIPANTS) {
        throw new AppError(400, "INVALID_PARTICIPANTS", `Maximum ${MAX_PARTICIPANTS} participants allowed`);
    }

    const seen = new Set();
    const normalized = [];
    for (const p of participants) {
        const userId = normalizeUuid(p?.userId ?? p?.user_id);
        if (seen.has(userId)) {
            throw new AppError(400, "DUPLICATE_PARTICIPANT", `Duplicate participant ${userId}`);
        }
        seen.add(userId);
        const isIncluded = p?.isIncluded === undefined ? (p?.is_included === undefined ? true : Boolean(p.is_included)) : Boolean(p.isIncluded);
        if (!isIncluded) continue;
        normalized.push({ userId, raw: p });
    }

    if (normalized.length === 0) {
        throw new AppError(400, "INVALID_PARTICIPANTS", "At least one included participant is required");
    }

    normalized.sort((a, b) => a.userId.localeCompare(b.userId));

    if (splitMethod === "equal") {
        const count = BigInt(normalized.length);
        const base = total / count;
        let remainder = total % count;
        return normalized.map((item) => {
            const extra = remainder > 0n ? 1n : 0n;
            if (remainder > 0n) remainder -= 1n;
            return {
                userId: item.userId,
                shareMinor: (base + extra).toString(),
                percentageBps: null,
                shareWeight: null,
                isIncluded: true
            };
        });
    }

    if (splitMethod === "exact") {
        let sum = 0n;
        const rows = normalized.map((item) => {
            const share = parseNonNegativeMinor(
                item.raw.shareMinor ?? item.raw.share_minor,
                `shareMinor for ${item.userId}`
            );
            sum += share;
            return {
                userId: item.userId,
                shareMinor: share.toString(),
                percentageBps: null,
                shareWeight: null,
                isIncluded: true
            };
        });
        if (sum !== total) {
            throw new AppError(
                400,
                "SPLIT_SUM_MISMATCH",
                `Exact shares sum (${sum.toString()}) must equal amountMinor (${total.toString()})`
            );
        }
        return rows;
    }

    if (splitMethod === "percentage") {
        let totalBps = 0;
        const items = normalized.map((item) => {
            let bps;
            if (item.raw.percentageBps !== undefined || item.raw.percentage_bps !== undefined) {
                const rawBps = item.raw.percentageBps ?? item.raw.percentage_bps;
                if (!Number.isInteger(rawBps) || rawBps < 0 || rawBps > 10_000) {
                    throw new AppError(400, "INVALID_PERCENTAGE", "percentageBps must be an integer 0..10000");
                }
                bps = rawBps;
            } else {
                bps = parsePercentageToBps(item.raw.percentage);
            }
            totalBps += bps;
            return { userId: item.userId, bps, weight: BigInt(bps) };
        });

        if (totalBps !== 10_000) {
            throw new AppError(
                400,
                "INVALID_PERCENTAGE_TOTAL",
                `Percentages must sum to exactly 100.00% (got ${(totalBps / 100).toFixed(2)}%)`
            );
        }

        const allocated = allocateByWeights(total, items);
        return allocated.map((item) => ({
            userId: item.userId,
            shareMinor: item.shareMinor.toString(),
            percentageBps: item.bps,
            shareWeight: null,
            isIncluded: true
        }));
    }

    // splitMethod === "shares"
    const items = normalized.map((item) => {
        const rawW = item.raw.shareWeight ?? item.raw.share_weight ?? item.raw.shares;
        const w = typeof rawW === "string" && /^\d+$/.test(rawW.trim()) ? Number(rawW.trim()) : rawW;
        if (!Number.isInteger(w) || w < 1 || w > 1_000_000) {
            throw new AppError(400, "INVALID_SHARE_WEIGHT", "shareWeight must be an integer between 1 and 1000000");
        }
        return { userId: item.userId, shareWeight: w, weight: BigInt(w) };
    });

    const allocated = allocateByWeights(total, items);
    return allocated.map((item) => ({
        userId: item.userId,
        shareMinor: item.shareMinor.toString(),
        percentageBps: null,
        shareWeight: item.shareWeight,
        isIncluded: true
    }));
}
