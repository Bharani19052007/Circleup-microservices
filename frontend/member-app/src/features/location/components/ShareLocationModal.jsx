import { useState } from "react";
import { Crosshair, Loader2, Navigation } from "lucide-react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { locationService } from "../../../services/locationService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";

export function ShareLocationModal({ open, onClose, groupId, onShared }) {
  const pushToast = useUiStore((s) => s.pushToast);
  const [latitude, setLatitude] = useState("12.9716");
  const [longitude, setLongitude] = useState("77.5946");
  const [duration, setDuration] = useState("30");
  const [locating, setLocating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const detectBrowserLocation = () => {
    if (!navigator.geolocation) {
      setError("Browser geolocation is unavailable; enter coordinates manually.");
      return;
    }
    setLocating(true);
    setError("");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(pos.coords.latitude.toFixed(6));
        setLongitude(pos.coords.longitude.toFixed(6));
        setLocating(false);
      },
      () => {
        setLocating(false);
        setError("Location permission denied or timed out; enter coordinates manually.");
      },
      { timeout: 8000 }
    );
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    const lat = Number(latitude);
    const lng = Number(longitude);
    const dur = Number(duration);

    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      setError("Latitude must be between -90 and 90.");
      return;
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      setError("Longitude must be between -180 and 180.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await locationService.startSharing({
        groupId,
        latitude: lat,
        longitude: lng,
        duration: dur,
      });
      pushToast({ title: "Live location sharing started", description: `Expires in ${dur} min`, tone: "success" });
      onShared?.(result);
      onClose();
    } catch (err) {
      setError(extractApiError(err, "Unable to start location sharing"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Share Live Location"
      subtitle="Visible only to verified members of this group until expiration or stop."
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3 py-2 text-xs text-[var(--cu-danger)]">
            {error}
          </div>
        )}

        <Button type="button" variant="secondary" size="sm" onClick={detectBrowserLocation} disabled={locating} className="w-full">
          {locating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Crosshair className="h-4 w-4" />}
          Use current device GPS
        </Button>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="share-lat" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Latitude
            </label>
            <input
              id="share-lat"
              type="number"
              step="any"
              value={latitude}
              onChange={(e) => setLatitude(e.target.value)}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
          </div>
          <div>
            <label htmlFor="share-lng" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Longitude
            </label>
            <input
              id="share-lng"
              type="number"
              step="any"
              value={longitude}
              onChange={(e) => setLongitude(e.target.value)}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
          </div>
        </div>

        <div>
          <label htmlFor="share-dur" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Duration
          </label>
          <select
            id="share-dur"
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          >
            <option value="15">15 minutes</option>
            <option value="30">30 minutes</option>
            <option value="60">1 hour</option>
            <option value="240">4 hours</option>
          </select>
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Navigation className="h-4 w-4" />}
            Start Sharing
          </Button>
        </div>
      </form>
    </Modal>
  );
}
