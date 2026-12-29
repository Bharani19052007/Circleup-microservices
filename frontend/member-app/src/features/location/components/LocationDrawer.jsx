import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Navigation, Square, Trash2 } from "lucide-react";
import { Button } from "../../../components/Button";
import { EmptyState } from "../../../components/EmptyState";
import { Skeleton } from "../../../components/Skeleton";
import { LocationMapCanvas } from "./LocationMapCanvas";
import { locationService } from "../../../services/locationService";
import { useUiStore } from "../../../store/uiStore";
import { extractApiError, formatMessageTime } from "../../../lib/utils";

export function LocationDrawer({
  groupId,
  currentUserId,
  onOpenShareModal,
  onOpenPinModal,
}) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const liveQuery = useQuery({
    queryKey: ["location", "live", groupId],
    queryFn: () => locationService.getLiveLocations(groupId),
    enabled: Boolean(groupId),
    refetchInterval: 20_000,
  });

  const pinsQuery = useQuery({
    queryKey: ["location", "pins", groupId],
    queryFn: () => locationService.getPins(groupId),
    enabled: Boolean(groupId),
  });

  const myActiveShare = (liveQuery.data || []).find((loc) => loc.user_id === currentUserId);

  const handleStopSharing = async () => {
    try {
      await locationService.stopSharing(groupId);
      await queryClient.invalidateQueries({ queryKey: ["location", "live", groupId] });
      pushToast({ title: "Location sharing stopped", description: "Coordinates cleared from live DB.", tone: "info" });
    } catch (err) {
      pushToast({ title: "Could not stop sharing", description: extractApiError(err), tone: "error" });
    }
  };

  const handleDeletePin = async (pinId) => {
    try {
      await locationService.deletePin(pinId);
      await queryClient.invalidateQueries({ queryKey: ["location", "pins", groupId] });
      pushToast({ title: "Pin deleted", tone: "info" });
    } catch (err) {
      pushToast({ title: "Could not delete pin", description: extractApiError(err), tone: "error" });
    }
  };

  if (!groupId) {
    return (
      <EmptyState
        icon={<MapPin className="h-6 w-6" />}
        title="Select a group first"
        description="Live locations and pins are isolated per CircleUp group."
      />
    );
  }

  return (
    <div className="cu-scroll flex-1 space-y-4 overflow-y-auto p-4">
      <div className="flex flex-wrap gap-2">
        <Button size="xs" onClick={onOpenShareModal} className="flex-1">
          <Navigation className="h-3.5 w-3.5" />
          {myActiveShare ? "Update share" : "Share live"}
        </Button>
        {myActiveShare && (
          <Button size="xs" variant="danger" onClick={handleStopSharing}>
            <Square className="h-3 w-3" />
            Stop
          </Button>
        )}
        <Button size="xs" variant="secondary" onClick={onOpenPinModal}>
          <MapPin className="h-3.5 w-3.5" />
          Drop pin
        </Button>
      </div>

      <LocationMapCanvas
        liveLocations={liveQuery.data || []}
        pins={pinsQuery.data || []}
      />

      <div>
        <h5 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--cu-text-subtle)]">
          Active Live Shares ({liveQuery.data?.length ?? 0})
        </h5>
        {liveQuery.isLoading ? (
          <Skeleton className="h-14 w-full" />
        ) : liveQuery.isError ? (
          <p className="text-xs text-[var(--cu-danger)]">
            {extractApiError(liveQuery.error, "Unable to fetch live locations")}
          </p>
        ) : (liveQuery.data || []).length === 0 ? (
          <p className="text-xs text-[var(--cu-text-muted)]">No members currently sharing live location.</p>
        ) : (
          <div className="space-y-1.5">
            {liveQuery.data.map((loc) => (
              <div
                key={loc.user_id}
                className="flex items-center justify-between rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-xs"
              >
                <div>
                  <p className="font-semibold text-[var(--cu-text)]">
                    {loc.user_id === currentUserId ? "You" : `Member ${String(loc.user_id).slice(0, 8)}`}
                  </p>
                  <p className="text-[11px] text-[var(--cu-text-muted)]">
                    {Number(loc.latitude).toFixed(4)}, {Number(loc.longitude).toFixed(4)}
                  </p>
                </div>
                <span className="text-[10px] text-[var(--cu-accent)] font-medium">
                  Until {formatMessageTime(loc.expires_at)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <h5 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--cu-text-subtle)]">
          Group Location Pins ({pinsQuery.data?.length ?? 0})
        </h5>
        {pinsQuery.isLoading ? (
          <Skeleton className="h-14 w-full" />
        ) : (pinsQuery.data || []).length === 0 ? (
          <p className="text-xs text-[var(--cu-text-muted)]">No pins saved in this group yet.</p>
        ) : (
          <div className="space-y-1.5">
            {pinsQuery.data.map((pin) => (
              <div
                key={pin.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-semibold text-[var(--cu-text)]">{pin.label}</p>
                  <p className="text-[11px] text-[var(--cu-text-muted)]">
                    {Number(pin.latitude).toFixed(4)}, {Number(pin.longitude).toFixed(4)}
                  </p>
                </div>
                {pin.user_id === currentUserId && (
                  <button
                    type="button"
                    onClick={() => handleDeletePin(pin.id)}
                    title="Delete pin"
                    className="rounded p-1 text-[var(--cu-text-muted)] hover:bg-[var(--cu-danger)]/10 hover:text-[var(--cu-danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
