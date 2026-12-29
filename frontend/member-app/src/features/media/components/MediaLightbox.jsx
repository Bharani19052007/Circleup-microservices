import { Download, X } from "lucide-react";
import { Button } from "../../../components/Button";
import { formatBytes, formatMessageTime } from "../../../lib/utils";

export function MediaLightbox({ media, onClose, onDownload }) {
  if (!media) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={media.file_name || "Media Preview"}
      className="fixed inset-0 z-[70] flex flex-col bg-black/85 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex items-center justify-between text-white"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{media.file_name}</p>
          <p className="text-xs text-white/70">
            {formatBytes(media.file_size)} • {formatMessageTime(media.created_at)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => onDownload?.(media)}
          >
            <Download className="h-4 w-4" />
            Download
          </Button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="rounded-xl bg-white/10 p-2 text-white hover:bg-white/20"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      <div
        className="flex min-h-0 flex-1 items-center justify-center py-4"
        onClick={(e) => e.stopPropagation()}
      >
        <img
          src={media.imageUrl || media.thumbnailUrl}
          alt={media.file_name || "Media preview"}
          className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
        />
      </div>
    </div>
  );
}
