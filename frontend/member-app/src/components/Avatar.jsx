import { useState } from "react";
import { Users } from "lucide-react";
import { cn, getInitials } from "../lib/utils";

const AVATAR_TONES = [
  "bg-emerald-600/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300",
  "bg-teal-600/15 text-teal-700 dark:bg-teal-400/20 dark:text-teal-300",
  "bg-sky-600/15 text-sky-700 dark:bg-sky-400/20 dark:text-sky-300",
  "bg-amber-600/15 text-amber-700 dark:bg-amber-400/20 dark:text-amber-300",
];

function toneForName(name = "") {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

export function Avatar({
  src,
  name = "CircleUp",
  size = "md",
  isGroup = false,
  online = false,
  className = "",
}) {
  const [failedSrc, setFailedSrc] = useState(null);
  const imgError = Boolean(src) && failedSrc === src;

  const dims =
    size === "sm"
      ? "h-8 w-8 text-xs"
      : size === "lg"
      ? "h-12 w-12 text-base"
      : size === "xl"
      ? "h-20 w-20 text-xl"
      : "h-10 w-10 text-sm";

  const showImage = Boolean(src) && !imgError;

  return (
    <div
      data-avatar-mode={showImage ? "image" : "fallback"}
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
    >
      {showImage ? (
        <img
          src={src}
          alt={name}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedSrc(src)}
          className={cn(dims, "rounded-full object-cover ring-1 ring-black/5 dark:ring-white/10")}
        />
      ) : (
        <div
          className={cn(
            dims,
            toneForName(name),
            "flex items-center justify-center rounded-full font-semibold ring-1 ring-black/5 dark:ring-white/10"
          )}
        >
          {isGroup ? <Users className="h-[46%] w-[46%]" /> : getInitials(name)}
        </div>
      )}

      {online && (
        <span
          title="Online"
          className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-[var(--cu-accent)] ring-2 ring-[var(--cu-surface)]"
        />
      )}
    </div>
  );
}
