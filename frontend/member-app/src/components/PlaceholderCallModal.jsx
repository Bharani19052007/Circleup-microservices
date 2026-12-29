import { PhoneCall, Video } from "lucide-react";
import { Modal } from "./Modal";
import { Button } from "./Button";

export function PlaceholderCallModal({ open, mode = "audio", chatName = "", onClose }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={mode === "video" ? "Video Calling Unavailable" : "Voice Calling Unavailable"}
      subtitle={chatName ? `Selected conversation: ${chatName}` : undefined}
    >
      <div className="flex flex-col items-center py-2 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--cu-accent-soft)] text-[var(--cu-accent)]">
          {mode === "video" ? <Video className="h-6 w-6" /> : <PhoneCall className="h-6 w-6" />}
        </div>
        <p className="text-sm text-[var(--cu-text)]">
          WebRTC audio and video calling controls are UI placeholders in this CircleUp release.
        </p>
        <p className="mt-1.5 text-xs text-[var(--cu-text-muted)]">
          No backend signaling or media-relay microservice is currently active for calls, so no call session was started.
        </p>
        <Button onClick={onClose} className="mt-5 w-full">
          Got it
        </Button>
      </div>
    </Modal>
  );
}
