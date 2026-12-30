import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CreditCard, FlaskConical, Loader2 } from "lucide-react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { paymentService } from "../../../services/paymentService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";
import { CURRENCY_OPTIONS, parseAmountToMinor } from "../../expenses/utils/splitMath";
import { buildPaymentCardMessage } from "../utils/paymentFormat";

function memberLabel(member) {
  return member?.full_name || member?.username || member?.email || member?.user_id?.slice(0, 8) || "Member";
}

export function PaymentRequestModal({
  open,
  onClose,
  groupId,
  members = [],
  currentUserId,
  prefill = null,
  onSendChatCard,
}) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const others = members.filter((m) => m.user_id !== currentUserId);
  const [mode, setMode] = useState(prefill?.mode || "pay");
  const [counterpartyId, setCounterpartyId] = useState(prefill?.counterpartyId || others[0]?.user_id || "");
  const [amount, setAmount] = useState(prefill?.amount || "");
  const [currency, setCurrency] = useState(prefill?.currency || "INR");
  const [description, setDescription] = useState(prefill?.description || "");
  const [notes, setNotes] = useState("");
  const [postToChat, setPostToChat] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const amountMinor = parseAmountToMinor(amount);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!amountMinor || !counterpartyId || !description.trim()) return;
    setSubmitting(true);
    try {
      const payerUserId = mode === "pay" ? currentUserId : counterpartyId;
      const recipientUserId = mode === "pay" ? counterpartyId : currentUserId;
      const created = await paymentService.createRequest(groupId, {
        payerUserId,
        recipientUserId,
        amountMinor: amountMinor.toString(),
        currency,
        description: description.trim(),
        notes: notes.trim() || null,
        idempotencyKey: crypto.randomUUID(),
        expenseSettlementId: prefill?.expenseSettlementId || null,
        validateOutstanding: Boolean(prefill?.fromExpense),
      });

      if (postToChat && onSendChatCard && created?.id) {
        onSendChatCard(buildPaymentCardMessage({ groupId, paymentRequestId: created.id }));
      }

      await queryClient.invalidateQueries({ queryKey: ["payments", groupId] });
      pushToast({ title: "Sandbox payment request created", tone: "success" });
      onClose?.();
    } catch (err) {
      pushToast({ title: "Could not create payment request", description: extractApiError(err), tone: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Sandbox Payment Request">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div
          role="note"
          className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
        >
          <FlaskConical className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <strong>Sandbox / Test Mode Only.</strong> No real money is transferred and no live bank or UPI rails are connected.
          </span>
        </div>

        <div className="flex rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setMode("pay")}
            className={`flex-1 rounded-lg px-3 py-1.5 font-semibold transition cursor-pointer ${
              mode === "pay" ? "bg-[var(--cu-accent)] text-white" : "text-[var(--cu-text-muted)]"
            }`}
          >
            Pay Member (Test)
          </button>
          <button
            type="button"
            onClick={() => setMode("request")}
            className={`flex-1 rounded-lg px-3 py-1.5 font-semibold transition cursor-pointer ${
              mode === "request" ? "bg-[var(--cu-accent)] text-white" : "text-[var(--cu-text-muted)]"
            }`}
          >
            Request Payment (Test)
          </button>
        </div>

        <div>
          <label htmlFor="pay-counterparty" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            {mode === "pay" ? "Recipient" : "Payer"}
          </label>
          <select
            id="pay-counterparty"
            required
            value={counterpartyId}
            onChange={(e) => setCounterpartyId(e.target.value)}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          >
            {others.length === 0 && <option value="">No other group members</option>}
            {others.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {memberLabel(m)}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="pay-amount" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Amount
            </label>
            <input
              id="pay-amount"
              type="text"
              inputMode="decimal"
              required
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
          </div>
          <div>
            <label htmlFor="pay-currency" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Currency
            </label>
            <select
              id="pay-currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            >
              {CURRENCY_OPTIONS.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="pay-desc" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Description
          </label>
          <input
            id="pay-desc"
            type="text"
            required
            maxLength={200}
            placeholder="Test settlement for dinner split..."
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          />
        </div>

        <textarea
          rows={2}
          maxLength={500}
          placeholder="Notes (optional)"
          aria-label="Payment notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="w-full resize-none rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-xs text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
        />

        <label className="flex items-center gap-2 text-xs text-[var(--cu-text-muted)] cursor-pointer">
          <input
            type="checkbox"
            checked={postToChat}
            onChange={(e) => setPostToChat(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--cu-accent)]"
          />
          Post sandbox payment card to group chat
        </label>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting || !amountMinor || !counterpartyId || !description.trim()}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CreditCard className="h-4 w-4" />}
            Create Test Request
          </Button>
        </div>
      </form>
    </Modal>
  );
}
