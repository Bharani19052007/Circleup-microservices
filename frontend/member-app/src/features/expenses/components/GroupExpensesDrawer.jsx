import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Paperclip,
  Plus,
  ReceiptIndianRupee,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import { Button } from "../../../components/Button";
import { expenseService } from "../../../services/expenseService";
import { mediaService } from "../../../services/mediaService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";
import { EXPENSE_CATEGORIES, buildExpenseCardMessage, formatMoney } from "../utils/splitMath";

function memberName(members, userId) {
  const m = members.find((x) => x.user_id === userId);
  return m?.full_name || m?.username || m?.email || `${String(userId || "").slice(0, 8)}…`;
}

export function GroupExpensesDrawer({ groupId, initialExpenseId = "", members = [], currentUserId, isOwner = false, onOpenAddExpense, onSendChatCard, onPaySuggestion }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [categoryFilter, setCategoryFilter] = useState("");
  const [payerFilter, setPayerFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [busyId, setBusyId] = useState("");
  const [expandedExpenseId, setExpandedExpenseId] = useState(initialExpenseId);
  const [receiptPreview, setReceiptPreview] = useState({ receiptId: "", url: "" });

  const detailsQuery = useQuery({
    queryKey: ["expenses", groupId, "details", expandedExpenseId],
    queryFn: () => expenseService.getExpenseDetails(expandedExpenseId),
    enabled: Boolean(expandedExpenseId),
    retry: false,
  });

  const balancesQuery = useQuery({
    queryKey: ["expenses", groupId, "balances"],
    queryFn: () => expenseService.getGroupBalances(groupId),
    retry: false,
  });

  const expensesQuery = useQuery({
    queryKey: ["expenses", groupId, "list", categoryFilter, payerFilter, fromDate],
    queryFn: () =>
      expenseService.listGroupExpenses(groupId, {
        limit: 50,
        offset: 0,
        ...(categoryFilter ? { category: categoryFilter } : {}),
        ...(payerFilter ? { payerId: payerFilter } : {}),
        ...(fromDate ? { fromDate } : {}),
      }),
    retry: false,
  });

  const settlementsQuery = useQuery({
    queryKey: ["expenses", groupId, "settlements"],
    queryFn: () => expenseService.listSettlements(groupId, { limit: 30, offset: 0 }),
    retry: false,
  });

  const serviceUnavailable = balancesQuery.isError && expensesQuery.isError;

  const handleRecordSettlement = async (suggestion) => {
    setBusyId(`rec-${suggestion.fromUserId}-${suggestion.toUserId}`);
    try {
      const created = await expenseService.recordSettlement(groupId, {
        clientSettlementId: crypto.randomUUID(),
        fromUserId: suggestion.fromUserId,
        toUserId: suggestion.toUserId,
        amountMinor: suggestion.amountMinor,
        currency: suggestion.currency,
        method: "manual",
      });
      if (onSendChatCard && created?.id) {
        onSendChatCard(
          buildExpenseCardMessage({
            kind: "settlement",
            settlementId: created.id,
            groupId,
            title: "Manual settlement recorded",
            amountMinor: created.amountMinor,
            currency: created.currency,
          })
        );
      }
      await queryClient.invalidateQueries({ queryKey: ["expenses", groupId] });
      pushToast({ title: "Settlement recorded (pending confirmation)", tone: "success" });
    } catch (err) {
      pushToast({ title: "Could not record settlement", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handleConfirmSettlement = async (settlementId) => {
    setBusyId(`cfm-${settlementId}`);
    try {
      await expenseService.confirmSettlement(settlementId);
      await queryClient.invalidateQueries({ queryKey: ["expenses", groupId] });
      pushToast({ title: "Settlement confirmed", tone: "success" });
    } catch (err) {
      pushToast({ title: "Confirmation failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handleCancelSettlement = async (settlementId) => {
    setBusyId(`cxl-${settlementId}`);
    try {
      await expenseService.cancelSettlement(settlementId, "Cancelled by participant");
      await queryClient.invalidateQueries({ queryKey: ["expenses", groupId] });
      pushToast({ title: "Settlement cancelled", tone: "info" });
    } catch (err) {
      pushToast({ title: "Cancel failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handleVoidExpense = async (expense) => {
    setBusyId(`void-${expense.id}`);
    try {
      await expenseService.voidExpense(expense.id, { version: expense.version, reason: "Voided from Group Expenses" });
      await queryClient.invalidateQueries({ queryKey: ["expenses", groupId] });
      pushToast({ title: "Expense voided", tone: "info" });
    } catch (err) {
      pushToast({ title: "Could not void expense", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handlePreviewReceipt = async (receipt) => {
    setBusyId(`prv-${receipt.id}`);
    try {
      const data = await mediaService.getDownloadUrl(receipt.mediaId);
      if (data?.downloadUrl) {
        setReceiptPreview({ receiptId: receipt.id, url: data.downloadUrl });
      }
    } catch (err) {
      pushToast({ title: "Could not load receipt", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handleRemoveReceipt = async (expenseId, receipt) => {
    setBusyId(`rmr-${receipt.id}`);
    try {
      await expenseService.removeReceipt(expenseId, receipt.id);
      setReceiptPreview((p) => (p.receiptId === receipt.id ? { receiptId: "", url: "" } : p));
      await queryClient.invalidateQueries({ queryKey: ["expenses", groupId] });
      pushToast({ title: "Receipt removed", tone: "info" });
    } catch (err) {
      pushToast({ title: "Could not remove receipt", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  if (serviceUnavailable) {
    return (
      <div className="cu-scroll flex-1 overflow-y-auto p-5 text-center space-y-3">
        <ReceiptIndianRupee className="mx-auto h-9 w-9 text-[var(--cu-text-subtle)]" />
        <h4 className="text-sm font-bold text-[var(--cu-text)]">Expense Service Offline</h4>
        <p className="text-xs leading-relaxed text-[var(--cu-text-muted)]">
          The Phase 11 Expense microservice is implemented locally and awaiting deployment approval before live balances can be loaded. No demo records are displayed.
        </p>
        <Button size="sm" variant="secondary" onClick={() => queryClient.invalidateQueries({ queryKey: ["expenses", groupId] })}>
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </Button>
      </div>
    );
  }

  const currencies = balancesQuery.data?.currencies || [];
  const expenses = expensesQuery.data?.items || [];
  const settlements = settlementsQuery.data?.items || [];

  return (
    <div className="cu-scroll flex-1 overflow-y-auto p-4 space-y-5">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--cu-text-muted)]">
          Group Balances
        </h4>
        <Button size="sm" onClick={onOpenAddExpense}>
          <Plus className="h-3.5 w-3.5" />
          Add Expense
        </Button>
      </div>

      {balancesQuery.isLoading ? (
        <div className="flex justify-center py-6">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--cu-accent)]" />
        </div>
      ) : currencies.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--cu-border)] p-4 text-center text-xs text-[var(--cu-text-muted)]">
          No active expenses yet. Add your first split expense to track balances.
        </div>
      ) : (
        currencies.map((bucket) => {
          const me = bucket.members.find((m) => m.userId === currentUserId);
          return (
            <div key={bucket.currency} className="space-y-3 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[11px] text-[var(--cu-text-muted)]">Total Spent ({bucket.currency})</p>
                  <p className="text-base font-bold text-[var(--cu-text)]">
                    {formatMoney(bucket.totalSpentMinor, bucket.currency)}
                  </p>
                </div>
                {me && (
                  <div className="text-right">
                    <p className="text-[11px] text-[var(--cu-text-muted)]">Your Net</p>
                    <p
                      className={`text-sm font-bold ${
                        BigInt(me.netMinor) >= 0n ? "text-[var(--cu-accent)]" : "text-[var(--cu-danger)]"
                      }`}
                    >
                      {formatMoney(me.netMinor, bucket.currency)}
                    </p>
                  </div>
                )}
              </div>

              {bucket.simplifiedSettlements.length > 0 && (
                <div className="space-y-1.5 border-t border-[var(--cu-border)] pt-2">
                  <p className="flex items-center gap-1 text-[11px] font-semibold text-[var(--cu-text-muted)]">
                    <ArrowRightLeft className="h-3 w-3" />
                    Who Owes Whom
                  </p>
                  {bucket.simplifiedSettlements.map((s) => {
                    const canRecord = s.fromUserId === currentUserId || s.toUserId === currentUserId;
                    const busy = busyId === `rec-${s.fromUserId}-${s.toUserId}`;
                    return (
                      <div key={`${s.fromUserId}-${s.toUserId}`} className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate text-[var(--cu-text)]">
                          {memberName(members, s.fromUserId)} → {memberName(members, s.toUserId)}
                        </span>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-semibold text-[var(--cu-accent)]">
                            {formatMoney(s.amountMinor, s.currency)}
                          </span>
                          {canRecord && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleRecordSettlement(s)}
                                className="rounded-lg bg-[var(--cu-accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--cu-accent)] cursor-pointer"
                              >
                                {busy ? "…" : "Settle"}
                              </button>
                              {onPaySuggestion && (
                                <button
                                  type="button"
                                  onClick={() => onPaySuggestion(s)}
                                  className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200 cursor-pointer"
                                >
                                  Pay (Test)
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })
      )}

      {settlements.some((s) => s.status === "pending") && (
        <section className="space-y-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--cu-text-muted)]">
            Pending Settlements
          </h4>
          {settlements
            .filter((s) => s.status === "pending")
            .map((s) => (
              <div key={s.id} className="rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-2.5 text-xs space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="truncate text-[var(--cu-text)]">
                    {memberName(members, s.fromUserId)} → {memberName(members, s.toUserId)}
                  </span>
                  <span className="font-bold text-[var(--cu-accent)]">
                    {formatMoney(s.amountMinor, s.currency)}
                  </span>
                </div>
                <div className="flex justify-end gap-1.5">
                  {s.toUserId === currentUserId && (
                    <button
                      type="button"
                      disabled={busyId === `cfm-${s.id}`}
                      onClick={() => handleConfirmSettlement(s.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-[var(--cu-accent)] px-2 py-1 text-[10px] font-semibold text-white cursor-pointer"
                    >
                      <CheckCircle2 className="h-3 w-3" /> Confirm
                    </button>
                  )}
                  {(s.createdBy === currentUserId || s.fromUserId === currentUserId || s.toUserId === currentUserId || isOwner) && (
                    <button
                      type="button"
                      disabled={busyId === `cxl-${s.id}`}
                      onClick={() => handleCancelSettlement(s.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--cu-border)] px-2 py-1 text-[10px] text-[var(--cu-text-muted)] cursor-pointer"
                    >
                      <XCircle className="h-3 w-3" /> Cancel
                    </button>
                  )}
                </div>
              </div>
            ))}
        </section>
      )}

      <section className="space-y-2">
        <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--cu-text-muted)]">
          Expense History
        </h4>
        <div className="grid grid-cols-2 gap-1.5">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
            className="rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-2 py-1 text-[11px] text-[var(--cu-text)]"
          >
            <option value="">All categories</option>
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
          <select
            value={payerFilter}
            onChange={(e) => setPayerFilter(e.target.value)}
            aria-label="Filter by payer"
            className="rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-2 py-1 text-[11px] text-[var(--cu-text)]"
          >
            <option value="">All payers</option>
            {members.map((m) => (
              <option key={m.user_id} value={m.user_id}>{memberName(members, m.user_id)}</option>
            ))}
          </select>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            aria-label="Filter from date"
            className="col-span-2 rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-2 py-1 text-[11px] text-[var(--cu-text)]"
          />
        </div>

        {expenses.length === 0 ? (
          <p className="py-4 text-center text-xs text-[var(--cu-text-muted)]">No matching expenses.</p>
        ) : (
          <div className="space-y-2">
            {expenses.map((exp) => {
              const canVoid = exp.status === "active" && (exp.createdBy === currentUserId || isOwner);
              const isExpanded = expandedExpenseId === exp.id;
              const receipts = isExpanded
                ? (detailsQuery.data?.receipts || []).filter((r) => !r.removedAt)
                : [];
              return (
                <div
                  key={exp.id}
                  className={`rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3 text-xs space-y-2 ${
                    exp.status === "voided" ? "opacity-55" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className={`truncate font-semibold text-[var(--cu-text)] ${exp.status === "voided" ? "line-through" : ""}`}>
                        {exp.description}
                      </p>
                      <p className="text-[11px] text-[var(--cu-text-muted)]">
                        Paid by {memberName(members, exp.paidBy)} · {exp.expenseDate} · {exp.splitMethod}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-bold text-[var(--cu-text)]">{formatMoney(exp.amountMinor, exp.currency)}</p>
                      <div className="mt-1 flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setExpandedExpenseId(isExpanded ? "" : exp.id)}
                          className="inline-flex items-center gap-1 text-[10px] text-[var(--cu-accent)] cursor-pointer"
                        >
                          <Paperclip className="h-3 w-3" /> {isExpanded ? "Hide" : "Receipts"}
                        </button>
                        {canVoid && (
                          <button
                            type="button"
                            disabled={busyId === `void-${exp.id}`}
                            onClick={() => handleVoidExpense(exp)}
                            className="inline-flex items-center gap-1 text-[10px] text-[var(--cu-danger)] cursor-pointer"
                          >
                            <Ban className="h-3 w-3" /> Void
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="border-t border-[var(--cu-border)] pt-2 space-y-1.5">
                      {detailsQuery.isLoading ? (
                        <p className="text-[11px] text-[var(--cu-text-muted)]">Loading receipts…</p>
                      ) : receipts.length === 0 ? (
                        <p className="text-[11px] text-[var(--cu-text-muted)]">No active receipts attached.</p>
                      ) : (
                        receipts.map((r) => {
                          const canRemove = exp.status === "active" && (r.uploadedBy === currentUserId || isOwner);
                          return (
                            <div key={r.id} className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="truncate text-[var(--cu-text)]">{r.fileName}</span>
                                <div className="flex shrink-0 items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={busyId === `prv-${r.id}`}
                                    onClick={() => handlePreviewReceipt(r)}
                                    className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[var(--cu-accent)] cursor-pointer"
                                  >
                                    <ExternalLink className="h-3 w-3" /> Preview
                                  </button>
                                  {canRemove && (
                                    <button
                                      type="button"
                                      disabled={busyId === `rmr-${r.id}`}
                                      onClick={() => handleRemoveReceipt(exp.id, r)}
                                      className="inline-flex items-center gap-0.5 text-[10px] text-[var(--cu-danger)] cursor-pointer"
                                    >
                                      <Trash2 className="h-3 w-3" /> Remove
                                    </button>
                                  )}
                                </div>
                              </div>
                              {receiptPreview.receiptId === r.id && receiptPreview.url && (
                                <img
                                  src={receiptPreview.url}
                                  alt={r.fileName}
                                  data-testid="drawer-receipt-preview"
                                  className="max-h-28 rounded-lg border border-[var(--cu-border)] object-contain"
                                />
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
