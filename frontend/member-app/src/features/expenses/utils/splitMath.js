export const EXPENSE_CARD_PREFIX = "[[CU_EXPENSE:";
export const EXPENSE_CARD_SUFFIX = "]]";

export const EXPENSE_CATEGORIES = [
  { id: "food", label: "Food" },
  { id: "travel", label: "Travel" },
  { id: "stay", label: "Stay" },
  { id: "shopping", label: "Shopping" },
  { id: "utilities", label: "Utilities" },
  { id: "entertainment", label: "Entertainment" },
  { id: "health", label: "Health" },
  { id: "transport", label: "Transport" },
  { id: "other", label: "Other" },
];

export const CURRENCY_OPTIONS = ["INR", "USD", "EUR", "GBP"];

const CURRENCY_SYMBOLS = {
  INR: "₹",
  USD: "$",
  EUR: "€",
  GBP: "£",
};

/**
 * Convert decimal amount string (e.g. "1250.50") to integer minor units (paise/cents)
 * strictly using string arithmetic — never floating-point multiplication.
 */
export function parseAmountToMinor(raw) {
  const s = String(raw ?? "").trim();
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const whole = BigInt(m[1]);
  const frac = BigInt((m[2] || "").padEnd(2, "0"));
  const minor = whole * 100n + frac;
  return minor > 0n && minor <= 99_999_999_999n ? minor : null;
}

export function formatMoney(minorValue, currency = "INR") {
  let n;
  try {
    n = typeof minorValue === "bigint" ? minorValue : BigInt(String(minorValue ?? 0));
  } catch {
    n = 0n;
  }
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, "0");
  const sym = CURRENCY_SYMBOLS[currency] || `${currency} `;
  return `${neg ? "-" : ""}${sym}${whole.toLocaleString("en-IN")}.${frac}`;
}

export function parsePercentageToBps(raw) {
  const s = String(raw ?? "").trim();
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  return bps >= 0 && bps <= 10_000 ? bps : null;
}

function allocateByWeights(totalMinor, items) {
  const totalWeight = items.reduce((acc, it) => acc + it.weight, 0n);
  if (totalWeight <= 0n) return null;
  const rows = items.map((it) => {
    const num = totalMinor * it.weight;
    return { ...it, shareMinor: num / totalWeight, rem: num % totalWeight };
  });
  let left = totalMinor - rows.reduce((acc, r) => acc + r.shareMinor, 0n);
  const order = [...rows].sort((a, b) =>
    b.rem !== a.rem ? (b.rem > a.rem ? 1 : -1) : a.userId.localeCompare(b.userId)
  );
  for (let i = 0; i < order.length && left > 0n; i += 1) {
    order[i].shareMinor += 1n;
    left -= 1n;
  }
  return rows.sort((a, b) => a.userId.localeCompare(b.userId));
}

export function previewExpenseSplit({ amountMinor, splitMethod, participants }) {
  if (!amountMinor || amountMinor <= 0n || !Array.isArray(participants) || participants.length === 0) {
    return { ok: false, error: "Enter a positive amount and select at least one participant.", shares: [] };
  }
  const sorted = [...participants].sort((a, b) => a.userId.localeCompare(b.userId));

  if (splitMethod === "equal") {
    const count = BigInt(sorted.length);
    const base = amountMinor / count;
    let rem = amountMinor % count;
    return {
      ok: true,
      error: "",
      shares: sorted.map((p) => {
        const extra = rem > 0n ? 1n : 0n;
        if (rem > 0n) rem -= 1n;
        return { userId: p.userId, shareMinor: (base + extra).toString() };
      }),
    };
  }

  if (splitMethod === "exact") {
    let sum = 0n;
    const shares = [];
    for (const p of sorted) {
      const m = p.exactValue === "" || p.exactValue === "0" || p.exactValue === "0.00" ? 0n : parseAmountToMinor(p.exactValue);
      if (m === null) return { ok: false, error: "Enter valid non-negative exact amounts.", shares: [] };
      sum += m;
      shares.push({ userId: p.userId, shareMinor: m.toString() });
    }
    if (sum !== amountMinor) {
      return {
        ok: false,
        error: `Exact shares sum to ${formatMoney(sum)} instead of ${formatMoney(amountMinor)}.`,
        shares,
      };
    }
    return { ok: true, error: "", shares };
  }

  if (splitMethod === "percentage") {
    let totalBps = 0;
    const items = [];
    for (const p of sorted) {
      const bps = parsePercentageToBps(p.percentValue);
      if (bps === null) return { ok: false, error: "Percentages must be 0–100 (up to 2 decimals).", shares: [] };
      totalBps += bps;
      items.push({ userId: p.userId, percentageBps: bps, weight: BigInt(bps) });
    }
    if (totalBps !== 10_000) {
      return { ok: false, error: `Percentages sum to ${(totalBps / 100).toFixed(2)}% (must be 100.00%).`, shares: [] };
    }
    const alloc = allocateByWeights(amountMinor, items);
    return {
      ok: true,
      error: "",
      shares: alloc.map((a) => ({ userId: a.userId, percentageBps: a.percentageBps, shareMinor: a.shareMinor.toString() })),
    };
  }

  const items = [];
  for (const p of sorted) {
    const w = Number(p.weightValue);
    if (!Number.isInteger(w) || w < 1) {
      return { ok: false, error: "Share weights must be positive integers.", shares: [] };
    }
    items.push({ userId: p.userId, shareWeight: w, weight: BigInt(w) });
  }
  const alloc = allocateByWeights(amountMinor, items);
  return {
    ok: true,
    error: "",
    shares: alloc.map((a) => ({ userId: a.userId, shareWeight: a.shareWeight, shareMinor: a.shareMinor.toString() })),
  };
}

/**
 * Encode a compact structured expense/settlement card inside a standard text message
 * so it works across existing Messaging persistence, RLS, receipts, and Socket.IO
 * without modifying messaging_service.messages.type CHECK constraint.
 */
export function buildExpenseCardMessage({ kind = "expense", expenseId, settlementId, groupId }) {
  const payload = { k: kind, g: groupId, id: kind === "settlement" ? settlementId : expenseId };
  return `${EXPENSE_CARD_PREFIX}${JSON.stringify(payload)}${EXPENSE_CARD_SUFFIX}`;
}

export function isCardId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

export function parseExpenseCardMessage(text, expectedGroup) {
  if (typeof text !== "string" || text.length > 2048) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith(EXPENSE_CARD_PREFIX) || !trimmed.endsWith(EXPENSE_CARD_SUFFIX)) return null;
  try {
    const { k, g, id } = JSON.parse(trimmed.slice(EXPENSE_CARD_PREFIX.length, -EXPENSE_CARD_SUFFIX.length));
    if (!["expense", "settlement"].includes(k) || !isCardId(g) || !isCardId(id)) return null;
    if (expectedGroup !== undefined && g.toLowerCase() !== expectedGroup?.toLowerCase()) return null;
    return { kind: k, groupId: g.toLowerCase(), entityId: id.toLowerCase() };
  } catch {
    return null;
  }
}

/**
 * Convert raw chat-card marker text to a safe human-readable sidebar label.
 * Never exposes raw protocol markers or trusts embedded metadata (title/amount).
 */
export function formatExpenseCardPreview(text) {
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  if (!trimmed.startsWith(EXPENSE_CARD_PREFIX)) return text;
  const parsed = parseExpenseCardMessage(trimmed);
  if (parsed?.kind === "expense") return "Split expense";
  if (parsed?.kind === "settlement") return "Settlement update";
  return "Expense update";
}
