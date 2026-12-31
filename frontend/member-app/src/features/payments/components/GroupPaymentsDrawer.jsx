import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  CreditCard,
  FlaskConical,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  XCircle,
} from "lucide-react";
import { Button } from "../../../components/Button";
import { paymentService } from "../../../services/paymentService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";
import { formatMoney } from "../../expenses/utils/splitMath";
import { PAYMENT_STATUS_META } from "../utils/paymentFormat";

function memberName(members, userId) {
  const m = members.find((x) => x.user_id === userId);
  return m?.full_name || m?.username || m?.email || `${String(userId || "").slice(0, 8)}…`;
}

function StatusBadge({ status }) {
  const meta = PAYMENT_STATUS_META[status] || { label: status, tone: "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300" };
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${meta.tone}`}>
      {meta.label}
    </span>
  );
}

export function GroupPaymentsDrawer({ groupId, focusId, members = [], currentUserId, isOwner = false, onOpenRequestModal }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [tab, setTab] = useState("requests");
  const [direction, setDirection] = useState("all");
  const [busyId, setBusyId] = useState("");
  const [sandboxAttempt, setSandboxAttempt] = useState(null);

  const requestsQuery = useQuery({
    queryKey: ["payments", groupId, "requests", direction],
    queryFn: () => paymentService.listRequests(groupId, { direction, limit: 40, offset: 0 }),
    retry: false,
  });

  const transactionsQuery = useQuery({
    queryKey: ["payments", groupId, "transactions"],
    queryFn: () => paymentService.listTransactions(groupId, { limit: 40, offset: 0 }),
    retry: false,
  });

  const serviceOffline = requestsQuery.isError && transactionsQuery.isError;

  const handleStartCheckout = async (reqItem) => {
    setBusyId(`pay-${reqItem.id}`);
    try {
      const res = await paymentService.createAttempt(reqItem.id, crypto.randomUUID());
      setSandboxAttempt({ ...res.attempt, checkoutLabel: res.checkoutLabel, description: reqItem.description });
      await queryClient.invalidateQueries({ queryKey: ["payments", groupId] });
    } catch (err) {
      pushToast({ title: "Could not start sandbox checkout", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handleSimulateWebhook = async (outcome) => {
    if (!sandboxAttempt?.id) return;
    setBusyId(`sim-${outcome}`);
    try {
      await paymentService.simulateSandboxAttempt(sandboxAttempt.id, outcome);
      setSandboxAttempt(null);
      await queryClient.invalidateQueries({ queryKey: ["payments", groupId] });
      pushToast({
        title: outcome === "captured" ? "Sandbox payment verified (webhook)" : "Sandbox failure recorded",
        tone: outcome === "captured" ? "success" : "info",
      });
    } catch (err) {
      pushToast({ title: "Sandbox simulation failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handleCancel = async (reqId) => {
    setBusyId(`cxl-${reqId}`);
    try {
      await paymentService.cancelRequest(reqId, "Cancelled from Group Payments");
      await queryClient.invalidateQueries({ queryKey: ["payments", groupId] });
      pushToast({ title: "Payment request cancelled", tone: "info" });
    } catch (err) {
      pushToast({ title: "Could not cancel request", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  const handleRefund = async (tx) => {
    setBusyId(`rfnd-${tx.id}`);
    try {
      await paymentService.requestRefund(tx.id, {
        idempotencyKey: crypto.randomUUID(),
        reason: "Sandbox full refund",
      });
      await queryClient.invalidateQueries({ queryKey: ["payments", groupId] });
      pushToast({ title: "Sandbox refund processed", tone: "success" });
    } catch (err) {
      pushToast({ title: "Refund failed", description: extractApiError(err), tone: "error" });
    } finally {
      setBusyId("");
    }
  };

  if (serviceOffline) {
    return (
      <div className="cu-scroll flex-1 overflow-y-auto p-5 text-center space-y-3">
        <CreditCard className="mx-auto h-9 w-9 text-[var(--cu-text-subtle)]" />
        <h4 className="text-sm font-bold text-[var(--cu-text)]">Payment Service Offline (Local Only)</h4>
        <p className="text-xs leading-relaxed text-[var(--cu-text-muted)]">
          The Phase 12.1 Payment microservice is implemented locally on port 5007 and awaits deployment approval before live sandbox requests can be loaded. No demo records are shown.
        </p>
        <Button size="sm" variant="secondary" onClick={() => queryClient.invalidateQueries({ queryKey: ["payments", groupId] })}>
          <RefreshCw className="h-3.5 w-3.5" />
          Retry
        </Button>
      </div>
    );
  }

  const requests = requestsQuery.data?.items || [];
  const transactions = transactionsQuery.data?.items || [];

  return (
    <div className="cu-scroll flex-1 overflow-y-auto p-4 space-y-4">
      <div
        role="note"
        className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200"
      >
        <FlaskConical className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span><strong>Sandbox / Test Mode.</strong> Simulated payments only — zero real money transfers.</span>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab("requests")}
            className={`rounded-lg px-2.5 py-1 font-semibold cursor-pointer ${
              tab === "requests" ? "bg-[var(--cu-accent)] text-white" : "text-[var(--cu-text-muted)]"
            }`}
          >
            Requests
          </button>
          <button
            type="button"
            onClick={() => setTab("history")}
            className={`rounded-lg px-2.5 py-1 font-semibold cursor-pointer ${
              tab === "history" ? "bg-[var(--cu-accent)] text-white" : "text-[var(--cu-text-muted)]"
            }`}
          >
            History
          </button>
        </div>
        <Button size="sm" onClick={() => onOpenRequestModal?.(null)}>
          <Plus className="h-3.5 w-3.5" />
          New
        </Button>
      </div>

      {sandboxAttempt && (
        <section className="space-y-2 rounded-xl border border-[var(--cu-accent)]/40 bg-[var(--cu-accent-soft)] p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-[var(--cu-text)]">Sandbox Checkout</span>
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200">
              TEST
            </span>
          </div>
          <p className="text-[11px] text-[var(--cu-text-muted)]">
            {sandboxAttempt.description} · {formatMoney(sandboxAttempt.amountMinor, sandboxAttempt.currency)}
          </p>
          <p className="truncate font-mono text-[10px] text-[var(--cu-text-subtle)]">
            Order: {sandboxAttempt.providerOrderId}
          </p>
          <div className="flex flex-wrap gap-1.5 pt-1">
            <Button size="sm" disabled={Boolean(busyId)} onClick={() => handleSimulateWebhook("captured")}>
              {busyId === "sim-captured" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              Simulate Paid
            </Button>
            <Button size="sm" variant="secondary" disabled={Boolean(busyId)} onClick={() => handleSimulateWebhook("failed")}>
              <XCircle className="h-3.5 w-3.5" />
              Simulate Failed
            </Button>
            <button
              type="button"
              onClick={() => setSandboxAttempt(null)}
              className="px-2 py-1 text-[11px] text-[var(--cu-text-muted)] cursor-pointer"
            >
              Close
            </button>
          </div>
        </section>
      )}

      {tab === "requests" ? (
        <div className="space-y-3">
          <div className="flex gap-1.5 text-[11px]">
            {["all", "incoming", "outgoing"].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDirection(d)}
                className={`rounded-lg border px-2 py-0.5 capitalize cursor-pointer ${
                  direction === d
                    ? "border-[var(--cu-accent)] bg-[var(--cu-accent-soft)] text-[var(--cu-accent)] font-semibold"
                    : "border-[var(--cu-border)] text-[var(--cu-text-muted)]"
                }`}
              >
                {d}
              </button>
            ))}
          </div>

          {requestsQuery.isLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-[var(--cu-accent)]" /></div>
          ) : requests.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--cu-border)] p-4 text-center text-xs text-[var(--cu-text-muted)]">
              No sandbox payment requests yet.
            </p>
          ) : (
            [...requests].sort((a,b) => Number(b.id === focusId) - Number(a.id === focusId)).map((r) => {
              const isPayer = r.payerUserId === currentUserId;
              const canPay = isPayer && ["pending", "failed"].includes(r.status);
              const canCancel = (r.createdBy === currentUserId || isPayer || r.recipientUserId === currentUserId || isOwner)
                && ["pending", "failed"].includes(r.status);
              return (
                <div key={r.id} className="space-y-2 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3 text-xs">
                  {r.id === focusId && <strong className="text-[var(--cu-accent)]">From your notifications</strong>}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[var(--cu-text)]">{r.description}</p>
                      <p className="text-[11px] text-[var(--cu-text-muted)]">
                        {memberName(members, r.payerUserId)} → {memberName(members, r.recipientUserId)}
                      </p>
                    </div>
                    <div className="shrink-0 text-right space-y-1">
                      <p className="font-bold text-[var(--cu-text)]">{formatMoney(r.amountMinor, r.currency)}</p>
                      <StatusBadge status={r.status} />
                    </div>
                  </div>
                  {(canPay || canCancel) && (
                    <div className="flex justify-end gap-2 border-t border-[var(--cu-border)] pt-2">
                      {canPay && (
                        <button
                          type="button"
                          disabled={busyId === `pay-${r.id}`}
                          onClick={() => handleStartCheckout(r)}
                          className="rounded-lg bg-[var(--cu-accent)] px-2.5 py-1 text-[10px] font-semibold text-white cursor-pointer"
                        >
                          Pay (Sandbox)
                        </button>
                      )}
                      {canCancel && (
                        <button
                          type="button"
                          disabled={busyId === `cxl-${r.id}`}
                          onClick={() => handleCancel(r.id)}
                          className="rounded-lg border border-[var(--cu-border)] px-2 py-1 text-[10px] text-[var(--cu-text-muted)] cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {transactionsQuery.isLoading ? (
            <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin text-[var(--cu-accent)]" /></div>
          ) : transactions.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--cu-border)] p-4 text-center text-xs text-[var(--cu-text-muted)]">
              No verified sandbox transactions yet.
            </p>
          ) : (
            transactions.map((tx) => {
              const canRefund = tx.status === "confirmed" && (tx.recipientUserId === currentUserId || isOwner);
              return (
                <div key={tx.id} className="space-y-1.5 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-3 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[var(--cu-text)]">
                        {memberName(members, tx.payerUserId)} → {memberName(members, tx.recipientUserId)}
                      </p>
                      <p className="truncate font-mono text-[10px] text-[var(--cu-text-subtle)]">
                        {tx.providerTransactionId} · {tx.provider}
                      </p>
                    </div>
                    <div className="shrink-0 text-right space-y-1">
                      <p className="font-bold text-[var(--cu-text)]">{formatMoney(tx.amountMinor, tx.currency)}</p>
                      <StatusBadge status={tx.status} />
                    </div>
                  </div>
                  {canRefund && (
                    <div className="flex justify-end border-t border-[var(--cu-border)] pt-1.5">
                      <button
                        type="button"
                        disabled={busyId === `rfnd-${tx.id}`}
                        onClick={() => handleRefund(tx)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--cu-border)] px-2 py-0.5 text-[10px] text-[var(--cu-text-muted)] cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" /> Refund (Sandbox)
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
