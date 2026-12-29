import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, MapPin } from "lucide-react";
import { Modal } from "../../../components/Modal";
import { Button } from "../../../components/Button";
import { createPinSchema } from "../../../lib/validators";
import { locationService } from "../../../services/locationService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError } from "../../../lib/utils";

export function CreatePinModal({ open, onClose, groupId, onCreated }) {
  const pushToast = useUiStore((s) => s.pushToast);
  const [serverError, setServerError] = useState("");

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm({
    resolver: zodResolver(createPinSchema),
    defaultValues: { label: "", latitude: "12.9716", longitude: "77.5946" },
  });

  const onSubmit = async (values) => {
    setServerError("");
    try {
      const pin = await locationService.createPin({
        groupId,
        latitude: values.latitude,
        longitude: values.longitude,
        label: values.label,
      });
      pushToast({ title: "Location pin created", description: values.label, tone: "success" });
      reset();
      onCreated?.(pin);
      onClose();
    } catch (err) {
      setServerError(extractApiError(err, "Unable to drop location pin"));
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Drop a Group Location Pin" subtitle="Save a shared landmark or meetup point for members.">
      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        {serverError && (
          <div className="rounded-xl border border-[var(--cu-danger)]/30 bg-[var(--cu-danger)]/10 px-3 py-2 text-xs text-[var(--cu-danger)]">
            {serverError}
          </div>
        )}

        <div>
          <label htmlFor="pin-label" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
            Pin label
          </label>
          <input
            id="pin-label"
            type="text"
            maxLength={100}
            placeholder="e.g. Trailhead Meetup Spot"
            {...register("label")}
            className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3.5 py-2.5 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
          />
          {errors.label && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.label.message}</p>}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="pin-lat" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Latitude
            </label>
            <input
              id="pin-lat"
              type="number"
              step="any"
              {...register("latitude")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            {errors.latitude && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.latitude.message}</p>}
          </div>
          <div>
            <label htmlFor="pin-lng" className="mb-1 block text-xs font-semibold text-[var(--cu-text)]">
              Longitude
            </label>
            <input
              id="pin-lng"
              type="number"
              step="any"
              {...register("longitude")}
              className="w-full rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-sm text-[var(--cu-text)] outline-none focus:border-[var(--cu-accent)]"
            />
            {errors.longitude && <p className="mt-1 text-xs text-[var(--cu-danger)]">{errors.longitude.message}</p>}
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <MapPin className="h-4 w-4" />}
            Create Pin
          </Button>
        </div>
      </form>
    </Modal>
  );
}
