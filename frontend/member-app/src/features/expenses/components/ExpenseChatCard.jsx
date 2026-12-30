import { useQuery } from "@tanstack/react-query";
import { ReceiptIndianRupee } from "lucide-react";
import { useAuthSession } from "../../../hooks/useAuthSession";
import { expenseService } from "../../../services/expenseService";
import { formatMoney } from "../utils/splitMath";

export function ExpenseChatCard({ card, onOpenExpenses }) {
  const { user } = useAuthSession();
  const { groupId, kind, entityId } = card;
  const { data, error, isPending, isFetching } = useQuery({
    queryKey: ["expenses", groupId, "card", user?.id, kind, entityId],
    queryFn: ({ signal }) => expenseService.getCard(card, signal),
    enabled: Boolean(user?.id),
    retry: false,
    gcTime: 0,
  });
  if (!user || [401, 403].includes(error?.response?.status)) return <span>Access denied</span>;
  if (isPending || isFetching) return <span role="status">Loading expense…</span>;
  if (error || data?.groupId !== groupId || data?.id !== entityId || data?.kind !== kind) {
    return <span>Expense unavailable</span>;
  }
  return (
    <button type="button" onClick={() => onOpenExpenses?.()}
      className="flex w-full items-center gap-3 rounded-xl border border-[var(--cu-border)] px-3 py-2.5 text-left">
      <ReceiptIndianRupee className="size-5 shrink-0 text-[var(--cu-accent)]" />
      <span className="min-w-0 flex-1">
        <strong className="block truncate text-xs">{data.title}</strong>
        <span className="text-xs capitalize">{data.status}</span>
      </span>
      <strong className="text-xs">{formatMoney(data.amountMinor, data.currency)}</strong>
    </button>
  );
}
