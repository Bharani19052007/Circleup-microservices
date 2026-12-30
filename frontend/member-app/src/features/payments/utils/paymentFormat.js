export const PAYMENT_CARD_PREFIX = "[[CU_PAYMENT:";
export const PAYMENT_CARD_SUFFIX = "]]";

const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export function isPaymentCardId(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

/**
 * Compact untrusted chat-card marker carrying ONLY groupId and paymentRequestId.
 * Never embeds authoritative amounts, statuses, titles, or transaction references.
 */
export function buildPaymentCardMessage({ groupId, paymentRequestId }) {
  return `${PAYMENT_CARD_PREFIX}${JSON.stringify({ g: groupId, id: paymentRequestId })}${PAYMENT_CARD_SUFFIX}`;
}

export function parsePaymentCardMessage(text, expectedGroup) {
  if (typeof text !== "string" || text.length > 2048) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith(PAYMENT_CARD_PREFIX) || !trimmed.endsWith(PAYMENT_CARD_SUFFIX)) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(PAYMENT_CARD_PREFIX.length, -PAYMENT_CARD_SUFFIX.length));
    const g = parsed?.g;
    const id = parsed?.id;
    if (!isPaymentCardId(g) || !isPaymentCardId(id)) return null;
    if (expectedGroup !== undefined && g.toLowerCase() !== expectedGroup?.toLowerCase()) return null;
    return { groupId: g.toLowerCase(), entityId: id.toLowerCase() };
  } catch {
    return null;
  }
}

export function formatPaymentCardPreview(text) {
  if (typeof text !== "string") return "";
  const trimmed = text.trim();
  if (!trimmed.startsWith(PAYMENT_CARD_PREFIX)) return text;
  return parsePaymentCardMessage(trimmed) ? "Sandbox payment request" : "Payment update";
}

export const PAYMENT_STATUS_META = {
  pending: { label: "Pending", tone: "bg-amber-500/15 text-amber-700 dark:text-amber-300" },
  processing: { label: "Processing", tone: "bg-sky-500/15 text-sky-700 dark:text-sky-300" },
  confirmed: { label: "Sandbox Paid", tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" },
  failed: { label: "Failed", tone: "bg-red-500/15 text-red-700 dark:text-red-300" },
  expired: { label: "Expired", tone: "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300" },
  cancelled: { label: "Cancelled", tone: "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300" },
  refund_pending: { label: "Refund Pending", tone: "bg-purple-500/15 text-purple-700 dark:text-purple-300" },
  refunded: { label: "Refunded", tone: "bg-purple-500/15 text-purple-700 dark:text-purple-300" },
};
