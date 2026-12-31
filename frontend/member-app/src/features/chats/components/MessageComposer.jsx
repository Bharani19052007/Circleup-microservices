import { useRef, useState } from "react";
import {
  Smile,
  Paperclip,
  Send,
  Image as ImageIcon,
  MapPin,
  Navigation,
  ReceiptIndianRupee,
  CreditCard,
  X,
  Loader2,
} from "lucide-react";
import { EmojiPickerPopover } from "./EmojiPickerPopover";
import { cn } from "../../../lib/utils";

export function MessageComposer({
  chat,
  onSendMessage,
  onUploadImage,
  onOpenShareLocation,
  onOpenDropPin,
  onOpenAddExpense,
  onOpenPaymentModal,
  onTypingStart,
  onTypingStop,
}) {
  const [text, setText] = useState("");
  const [showEmoji, setShowEmoji] = useState(false);
  const [showAttach, setShowAttach] = useState(false);
  const [pendingFile, setPendingFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = useRef(null);

  const isGroup = chat?.kind === "group";

  const clearPendingFile = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPendingFile(null);
    setPreviewUrl("");
    setUploadProgress(0);
  };

  const handleFilePicked = (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setPendingFile(file);
    setPreviewUrl(URL.createObjectURL(file));
    setShowAttach(false);
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (isUploading) return;

    if (pendingFile && isGroup) {
      setIsUploading(true);
      setUploadProgress(10);
      try {
        const uploaded = await onUploadImage(pendingFile, (pct) => setUploadProgress(pct));
        if (text.trim()) {
          onSendMessage(text.trim(), { mediaAttachment: uploaded });
        }
        clearPendingFile();
        setText("");
      } catch {
        // Error toast is surfaced by the upload handler; preserve attachment and draft for retry.
      } finally {
        setIsUploading(false);
      }
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) return;
    onTypingStop?.();
    onSendMessage(trimmed);
    setText("");
    setShowEmoji(false);
  };

  return (
    <footer className="relative border-t border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2.5 sm:px-4">
      {showEmoji && (
        <EmojiPickerPopover
          onSelect={(emoji) => setText((prev) => `${prev}${emoji}`)}
        />
      )}

      {showAttach && (
        <div className="absolute bottom-16 left-12 z-30 w-56 rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-1.5 shadow-xl">
          <button
            type="button"
            disabled={!isGroup}
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm text-[var(--cu-text)] transition hover:bg-[var(--cu-surface-hover)] disabled:opacity-45 cursor-pointer"
          >
            <ImageIcon className="h-4 w-4 text-[var(--cu-accent)]" />
            <span>Upload image</span>
          </button>
          <button
            type="button"
            disabled={!isGroup}
            onClick={() => {
              setShowAttach(false);
              onOpenShareLocation?.();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm text-[var(--cu-text)] transition hover:bg-[var(--cu-surface-hover)] disabled:opacity-45 cursor-pointer"
          >
            <Navigation className="h-4 w-4 text-[var(--cu-accent)]" />
            <span>Share live location</span>
          </button>
          <button
            type="button"
            disabled={!isGroup}
            onClick={() => {
              setShowAttach(false);
              onOpenDropPin?.();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm text-[var(--cu-text)] transition hover:bg-[var(--cu-surface-hover)] disabled:opacity-45 cursor-pointer"
          >
            <MapPin className="h-4 w-4 text-[var(--cu-accent)]" />
            <span>Drop location pin</span>
          </button>
          <button
            type="button"
            disabled={!isGroup}
            onClick={() => {
              setShowAttach(false);
              onOpenAddExpense?.();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm text-[var(--cu-text)] transition hover:bg-[var(--cu-surface-hover)] disabled:opacity-45 cursor-pointer"
          >
            <ReceiptIndianRupee className="h-4 w-4 text-[var(--cu-accent)]" />
            <span>Split expense</span>
          </button>
          <button
            type="button"
            disabled={!isGroup}
            onClick={() => {
              setShowAttach(false);
              onOpenPaymentModal?.();
            }}
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm text-[var(--cu-text)] transition hover:bg-[var(--cu-surface-hover)] disabled:opacity-45 cursor-pointer"
          >
            <CreditCard className="h-4 w-4 text-[var(--cu-accent)]" />
            <span>Pay / Request (Test)</span>
          </button>
          {!isGroup && (
            <p className="px-3 py-1 text-[11px] text-[var(--cu-text-subtle)]">
              Media, location, expenses &amp; payments require a CircleUp group.
            </p>
          )}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={handleFilePicked}
      />

      {pendingFile && (
        <div className="mb-2.5 flex items-center gap-3 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-2">
          {previewUrl && (
            <img src={previewUrl} alt="Upload preview" className="h-12 w-12 rounded-lg object-cover" />
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold text-[var(--cu-text)]">{pendingFile.name}</p>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--cu-surface-hover)]">
              <div
                className="h-full bg-[var(--cu-accent)] transition-all"
                style={{ width: `${isUploading ? uploadProgress : 0}%` }}
              />
            </div>
          </div>
          {!isUploading && (
            <button
              type="button"
              onClick={clearPendingFile}
              aria-label="Remove attachment"
              className="rounded-lg p-1 text-[var(--cu-text-subtle)] hover:text-[var(--cu-text)]"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      <form onSubmit={handleSubmit} className="flex items-end gap-2">
        <button
          type="button"
          onClick={() => {
            setShowEmoji((v) => !v);
            setShowAttach(false);
          }}
          aria-label="Emoji picker"
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition cursor-pointer",
            showEmoji
              ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
              : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
          )}
        >
          <Smile className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={() => {
            setShowAttach((v) => !v);
            setShowEmoji(false);
          }}
          aria-label="Attach media or location"
          className={cn(
            "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition cursor-pointer",
            showAttach
              ? "bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]"
              : "text-[var(--cu-text-muted)] hover:bg-[var(--cu-surface-hover)]"
          )}
        >
          <Paperclip className="h-5 w-5" />
        </button>

        <textarea
          rows={1}
          value={text}
          onChange={(e) => {
            const val = e.target.value;
            setText(val);
            if (val.trim()) {
              onTypingStart?.();
            } else {
              onTypingStop?.();
            }
          }}
          onBlur={() => onTypingStop?.()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSubmit();
            }
          }}
          placeholder={
            isGroup
              ? "Write a group message or upload media..."
              : "Type a message..."
          }
          className="cu-scroll max-h-28 min-h-[40px] flex-1 resize-none rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface)] px-3.5 py-2 text-sm text-[var(--cu-text)] placeholder:text-[var(--cu-text-subtle)] outline-none focus:border-[var(--cu-accent)]"
        />

        <button
          type="submit"
          disabled={isUploading || (!text.trim() && !pendingFile)}
          aria-label="Send message"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--cu-accent)] text-white transition hover:bg-[var(--cu-accent-strong)] disabled:opacity-45 cursor-pointer"
        >
          {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </button>
      </form>
    </footer>
  );
}
