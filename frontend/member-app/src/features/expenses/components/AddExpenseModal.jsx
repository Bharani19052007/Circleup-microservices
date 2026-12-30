import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Paperclip, ReceiptIndianRupee } from "lucide-react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { expenseService } from "../../../services/expenseService";
import { mediaService } from "../../../services/mediaService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";
import {
  CURRENCY_OPTIONS,
  EXPENSE_CATEGORIES,
  buildExpenseCardMessage,
  formatMoney,
  parseAmountToMinor,
  previewExpenseSplit,
} from "../utils/splitMath";

function memberLabel(member) {
  return member?.full_name || member?.username || member?.email || member?.user_id?.slice(0, 8) || "Member";
}

export function AddExpenseModal({ open, onClose, groupId, members = [], currentUserId, onSendChatCard }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [category, setCategory] = useState("food");
  const [paidBy, setPaidBy] = useState(currentUserId || "");
  const [expenseDate, setExpenseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [splitMethod, setSplitMethod] = useState("equal");
  const [selectedIds, setSelectedIds] = useState(() => members.map((m) => m.user_id));
  const [customValues, setCustomValues] = useState({});
  const [receiptFile, setReceiptFile] = useState(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState("");

  const updateReceiptFile = (file) => {
    setReceiptPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return file ? URL.createObjectURL(file) : "";
    });
    setReceiptFile(file || null);
  };

  useEffect(() => {
    return () => {
      if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
    };
  }, [receiptPreviewUrl]);
  const [postToChat, setPostToChat] = useState(true);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const activeMembers = useMemo(
    () => (selectedIds.length > 0 ? members.filter((m) => selectedIds.includes(m.user_id)) : []),
    [members, selectedIds]
  );

  const amountMinor = parseAmountToMinor(amount);
  const splitPreview = useMemo(
    () =>
      previewExpenseSplit({
        amountMinor,
        splitMethod,
        participants: activeMembers.map((m) => ({
          userId: m.user_id,
          exactValue: customValues[m.user_id]?.exact ?? "",
          percentValue: customValues[m.user_id]?.percent ?? "",
          weightValue: customValues[m.user_id]?.weight ?? "1",
        })),
      }),
    [amountMinor, activeMembers, customValues, splitMethod]
  );

  const toggleMember = (userId) => {
    setSelectedIds((prev) => (prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]));
  };

  const setFieldVal = (userId, key, val) => {
    setCustomValues((prev) => ({ ...prev, [userId]: { ...(prev[userId] || {}), [key]: val } }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!splitPreview.ok || !amountMinor || !description.trim()) return;
    setSubmitting(true);
    try {
      const participants = splitPreview.shares.map((s) => ({
        userId: s.userId,
        ...(splitMethod === "exact" ? { shareMinor: s.shareMinor } : {}),
        ...(splitMethod === "percentage" ? { percentageBps: s.percentageBps } : {}),
        ...(splitMethod === "shares" ? { shareWeight: s.shareWeight } : {}),
      }));

      const created = await expenseService.createExpense({
        groupId,
        clientExpenseId: crypto.randomUUID(),
        paidBy: paidBy || currentUserId,
        description: description.trim(),
        category,
        amountMinor: amountMinor.toString(),
        currency,
        splitMethod,
        expenseDate,
        notes: notes.trim() || null,
        participants,
      });

      if (receiptFile && created?.id) {
        try {
          const uploaded = await mediaService.uploadImage({ groupId, file: receiptFile });
          const mediaId = uploaded?.id || uploaded?.media_id;
          if (mediaId) await expenseService.attachReceipt(created.id, mediaId);
        } catch (recErr) {
          pushToast({
            title: "Expense saved, receipt failed",
            description: extractApiError(recErr, "Attach receipt later from Expenses."),
            tone: "error",
          });
        }
      }

      if (postToChat && onSendChatCard && created?.id) {
        onSendChatCard(
          buildExpenseCardMessage({
            kind: "expense",
            expenseId: created.id,
            groupId,
            title: created.description,
            amountMinor: created.amountMinor,
            currency: created.currency,
            category: created.category,
            splitCount: participants.length,
          })
        );
      }

      await queryClient.invalidateQueries({ queryKey: ["expenses", groupId] });
      pushToast({ title: "Expense added", tone: "success" });
      setDescription("");
      setAmount("");
      setNotes("");
      updateReceiptFile(null);
      onClose?.();
    } catch (err) {
      pushToast({ title: "Could not add expense", description: extractApiError(err), tone: "error" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Add Group Expense">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label htmlFor="exp-desc" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Description
            </label>
            <input
              id="exp-desc"
              type="text"
              required
              maxLength={200}
              placeholder="Dinner, cab fare, hotel..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
          </div>
          <div>
            <label htmlFor="exp-cur" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Currency
            </label>
            <select
              id="exp-cur"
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

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="exp-amt" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Amount
            </label>
            <input
              id="exp-amt"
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
            <label htmlFor="exp-cat" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Category
            </label>
            <select
              id="exp-cat"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            >
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="exp-date" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Date
            </label>
            <input
              id="exp-date"
              type="date"
              required
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
          </div>
        </div>

        <div>
          <label htmlFor="exp-payer" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Paid by
          </label>
          <select
            id="exp-payer"
            value={paidBy}
            onChange={(e) => setPaidBy(e.target.value)}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          >
            {members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {memberLabel(m)}{m.user_id === currentUserId ? " (You)" : ""}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--cu-text)]">Split method</span>
            <div className="flex rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-0.5 text-xs">
              {["equal", "exact", "percentage", "shares"].map((method) => (
                <button
                  key={method}
                  type="button"
                  onClick={() => setSplitMethod(method)}
                  className={`rounded-lg px-2.5 py-1 capitalize transition cursor-pointer ${
                    splitMethod === method
                      ? "bg-[var(--cu-accent)] text-white font-semibold"
                      : "text-[var(--cu-text-muted)] hover:text-[var(--cu-text)]"
                  }`}
                >
                  {method}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] p-2">
            {members.map((m) => {
              const checked = selectedIds.includes(m.user_id);
              const previewShare = splitPreview.shares.find((s) => s.userId === m.user_id);
              return (
                <div key={m.user_id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs">
                  <label className="flex min-w-0 items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleMember(m.user_id)}
                      className="h-3.5 w-3.5 accent-[var(--cu-accent)]"
                    />
                    <span className="truncate text-[var(--cu-text)]">{memberLabel(m)}</span>
                  </label>
                  <div className="flex shrink-0 items-center gap-2">
                    {checked && splitMethod === "exact" && (
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="0.00"
                        value={customValues[m.user_id]?.exact ?? ""}
                        onChange={(e) => setFieldVal(m.user_id, "exact", e.target.value)}
                        className="w-20 rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface)] px-2 py-1 text-right text-xs"
                      />
                    )}
                    {checked && splitMethod === "percentage" && (
                      <input
                        type="text"
                        inputMode="decimal"
                        placeholder="%"
                        value={customValues[m.user_id]?.percent ?? ""}
                        onChange={(e) => setFieldVal(m.user_id, "percent", e.target.value)}
                        className="w-16 rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface)] px-2 py-1 text-right text-xs"
                      />
                    )}
                    {checked && splitMethod === "shares" && (
                      <input
                        type="number"
                        min={1}
                        step={1}
                        value={customValues[m.user_id]?.weight ?? "1"}
                        onChange={(e) => setFieldVal(m.user_id, "weight", e.target.value)}
                        className="w-14 rounded-lg border border-[var(--cu-border)] bg-[var(--cu-surface)] px-2 py-1 text-right text-xs"
                      />
                    )}
                    {checked && previewShare && (
                      <span className="font-semibold text-[var(--cu-accent)]">
                        {formatMoney(previewShare.shareMinor, currency)}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {!splitPreview.ok && amount && (
            <p className="text-xs text-[var(--cu-danger)]">{splitPreview.error}</p>
          )}
        </div>

        <div className="space-y-2 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-[var(--cu-text)] cursor-pointer">
              <Paperclip className="h-3.5 w-3.5 text-[var(--cu-accent)]" />
              <span>{receiptFile ? receiptFile.name : "Attach receipt (optional)"}</span>
              <input
                id="expense-receipt-input"
                data-testid="expense-receipt-input"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => updateReceiptFile(e.target.files?.[0] || null)}
              />
            </label>
            {receiptFile && (
              <button type="button" onClick={() => updateReceiptFile(null)} className="text-[var(--cu-danger)] cursor-pointer">
                Remove
              </button>
            )}
          </div>
          {receiptPreviewUrl && (
            <img
              src={receiptPreviewUrl}
              alt="Receipt preview"
              data-testid="expense-receipt-preview"
              className="h-16 w-16 rounded-lg border border-[var(--cu-border)] object-cover"
            />
          )}
        </div>

        <textarea
          rows={2}
          maxLength={500}
          placeholder="Notes (optional)"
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
          Post summary card to group chat
        </label>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting || !splitPreview.ok || !description.trim()}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ReceiptIndianRupee className="h-4 w-4" />}
            Save Expense
          </Button>
        </div>
      </form>
    </Modal>
  );
}
