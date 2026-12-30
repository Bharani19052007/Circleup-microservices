import { useQuery } from "@tanstack/react-query";
import { CreditCard } from "lucide-react";
import { useAuthSession } from "../../../hooks/useAuthSession";
import { paymentService } from "../../../services/paymentService";
import { formatMoney } from "../../expenses/utils/splitMath";
import { PAYMENT_STATUS_META } from "../utils/paymentFormat";

export function PaymentChatCard({ card, onOpenPayments }) {
  const { user } = useAuthSession();
  const { groupId, entityId } = card;
  const { data, error, isPending, isFetching } = useQuery({
    queryKey: ["payments", groupId, "card", user?.id, entityId],
    queryFn: ({ signal }) => paymentService.getCard(card, signal),
    enabled: Boolean(user?.id),
    retry: false,
    gcTime: 0,
  });
  if (!user || [401, 403].includes(error?.response?.status)) return <span>Access denied</span>;
  if (isPending || isFetching) return <span role="status">Loading payment…</span>;
  if (error || data?.groupId !== groupId || data?.id !== entityId || data?.sandboxMode !== true) {
    return <span>Payment unavailable</span>;
  }
  const meta = PAYMENT_STATUS_META[data.status] || { label: data.status, tone: "bg-zinc-500/15 text-zinc-700" };
  return (
    <button
      type="button"
      onClick={() => onOpenPayments?.()}
      className="flex w-full items-center gap-3 rounded-xl border border-[var(--cu-border)] px-3 py-2.5 text-left cursor-pointer"
    >
      <CreditCard className="size-5 shrink-0 text-[var(--cu-accent)]" />
      <span className="min-w-0 flex-1">
        <strong className="block truncate text-xs">{data.title}</strong>
        <span className="mt-0.5 inline-flex items-center gap-1.5 text-[10px]">
          <span className={`rounded-full px-1.5 py-0.5 font-semibold ${meta.tone}`}>{meta.label}</span>
          <span className="font-semibold text-amber-700 dark:text-amber-300">SANDBOX</span>
        </span>
      </span>
      <strong className="text-xs">{formatMoney(data.amountMinor, data.currency)}</strong>
    </button>
  );
}
