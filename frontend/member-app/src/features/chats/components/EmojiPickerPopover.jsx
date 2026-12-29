const QUICK_EMOJIS = [
  "👋", "😊", "👍", "🎉", "🔥", "❤️",
  "✅", "📍", "📷", "🚀", "🙌", "🤝",
  "💡", "💬", "⚡", "🌟", "🕒", "🗺️",
];

export function EmojiPickerPopover({ onSelect }) {
  return (
    <div
      role="dialog"
      aria-label="Emoji picker"
      className="absolute bottom-14 left-2 z-30 w-60 rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface)] p-2.5 shadow-xl"
    >
      <p className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--cu-text-subtle)]">
        Quick Reactions
      </p>
      <div className="grid grid-cols-6 gap-1">
        {QUICK_EMOJIS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onSelect(emoji)}
            className="flex h-8 w-8 items-center justify-center rounded-lg text-lg transition hover:bg-[var(--cu-surface-hover)] cursor-pointer"
          >
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
}
