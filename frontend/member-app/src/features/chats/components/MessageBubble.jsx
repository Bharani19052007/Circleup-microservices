import { AlertCircle, Check, CheckCheck, Clock, Download, MapPin, RotateCcw, Trash2 } from "lucide-react";
import { cn, formatMessageTime } from "../../../lib/utils";
import { ExpenseChatCard } from "../../expenses/components/ExpenseChatCard";
import { parseExpenseCardMessage } from "../../expenses/utils/splitMath";
import { PaymentChatCard } from "../../payments/components/PaymentChatCard";
import { parsePaymentCardMessage } from "../../payments/utils/paymentFormat";

export function MessageBubble({
  message,
  isGroup = false,
  groupId,
  onOpenMedia,
  onOpenLocation,
  onOpenExpenses,
  onOpenPayments,
  onRetry,
  onDiscard,
}) {
  const isOwn = Boolean(message.isOwn);
  const isFailed = message.deliveryState === "failed";
  const isDeleted = Boolean(message.deletedAt);
  const expenseCard = isGroup && groupId && !isDeleted ? parseExpenseCardMessage(message.text, groupId) : null;
  const paymentCard = isGroup && groupId && !isDeleted ? parsePaymentCardMessage(message.text, groupId) : null;

  return (
    <div className={cn("flex w-full", isOwn ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "relative max-w-[82%] sm:max-w-[68%] rounded-2xl px-3.5 py-2 shadow-xs border",
          isOwn
            ? isFailed
              ? "rounded-tr-sm bg-red-500/10 border-red-500/35 text-[var(--cu-text)]"
              : "rounded-tr-sm bg-[var(--cu-bubble-out)] border-[var(--cu-bubble-out-border)] text-[var(--cu-text)]"
            : "rounded-tl-sm bg-[var(--cu-bubble-in)] border-[var(--cu-bubble-in-border)] text-[var(--cu-text)]"
        )}
      >
        {!isOwn && isGroup && message.senderName && (
          <p className="mb-1 text-[11px] font-semibold text-[var(--cu-accent)]">
            {message.senderName}
          </p>
        )}

        {!isDeleted && message.mediaAttachment && (
          <div className="mb-2 overflow-hidden rounded-xl border border-black/10 dark:border-white/10 bg-black/5">
            {message.mediaAttachment.imageUrl ? (
              <button
                type="button"
                onClick={() => onOpenMedia?.(message.mediaAttachment)}
                className="block w-full text-left cursor-pointer"
              >
                <img
                  src={message.mediaAttachment.thumbnailUrl || message.mediaAttachment.imageUrl}
                  alt={message.mediaAttachment.file_name || "Shared media"}
                  className="max-h-60 w-full object-cover"
                />
              </button>
            ) : (
              <div className="flex items-center gap-2 p-2.5 text-xs">
                <Download className="h-4 w-4 text-[var(--cu-accent)]" />
                <span className="truncate font-medium">
                  {message.mediaAttachment.file_name || "Attachment"}
                </span>
              </div>
            )}
          </div>
        )}

        {!isDeleted && message.locationAttachment && (
          <button
            type="button"
            onClick={() => onOpenLocation?.()}
            className="mb-2 flex w-full items-center gap-2.5 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-left transition hover:bg-[var(--cu-surface-hover)] cursor-pointer"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
              <MapPin className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[var(--cu-text)]">
                {message.locationAttachment.label || "Live Location Shared"}
              </p>
              <p className="text-[11px] text-[var(--cu-text-muted)]">
                {Number(message.locationAttachment.latitude).toFixed(4)},{" "}
                {Number(message.locationAttachment.longitude).toFixed(4)}
              </p>
            </div>
          </button>
        )}

        {!isDeleted && !expenseCard && message.text?.trim().startsWith("[[CU_EXPENSE:") ? (
          <span>Expense unavailable</span>
        ) : expenseCard ? (
          <ExpenseChatCard card={expenseCard} onOpenExpenses={onOpenExpenses} />
        ) : !isDeleted && !paymentCard && message.text?.trim().startsWith("[[CU_PAYMENT:") ? (
          <span>Payment unavailable</span>
        ) : paymentCard ? (
          <PaymentChatCard card={paymentCard} onOpenPayments={onOpenPayments} />
        ) : (
          message.text && (
            <p
              className={cn(
                "whitespace-pre-wrap break-words text-[14px] leading-relaxed",
                isDeleted && "italic text-[var(--cu-text-muted)]"
              )}
            >
              {message.text}
            </p>
          )
        )}

        {isFailed && (
          <div className="mt-1.5 flex flex-wrap items-center justify-end gap-2 text-[11px] text-red-500">
            <span className="inline-flex items-center gap-1">
              <AlertCircle className="h-3 w-3" />
              {message.failureReason || "Failed to send"}
            </span>
            {onRetry && message.clientMsgId && (
              <button
                type="button"
                onClick={() => onRetry(message.clientMsgId)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold bg-red-500/15 hover:bg-red-500/25 cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" />
                Retry
              </button>
            )}
            {onDiscard && message.clientMsgId && (
              <button
                type="button"
                onClick={() => onDiscard(message.clientMsgId)}
                aria-label="Discard failed message"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--cu-text-muted)] hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
              >
                <Trash2 className="h-3 w-3" />
                Discard
              </button>
            )}
          </div>
        )}

        <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] text-[var(--cu-text-subtle)]">
          {message.editedAt && !isDeleted && <span>edited</span>}
          <span>{formatMessageTime(message.createdAt)}</span>
          {isOwn && (
            message.deliveryState === "read" || message.deliveryState === "synced_attachment" ? (
              <CheckCheck className="h-3.5 w-3.5 text-[var(--cu-accent)]" />
            ) : message.deliveryState === "delivered" ? (
              <CheckCheck className="h-3.5 w-3.5 text-[var(--cu-text-subtle)]" />
            ) : message.deliveryState === "sending" ? (
              <Clock className="h-3 w-3 text-[var(--cu-text-subtle)]" />
            ) : message.deliveryState === "failed" ? (
              <AlertCircle className="h-3 w-3 text-red-500" />
            ) : (
              <Check className="h-3.5 w-3.5" />
            )
          )}
        </div>
      </div>
    </div>
  );
}
