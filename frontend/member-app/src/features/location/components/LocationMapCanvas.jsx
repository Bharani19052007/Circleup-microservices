import { ExternalLink, MapPin } from "lucide-react";

export function LocationMapCanvas({ liveLocations = [], pins = [] }) {
  const points = [
    ...liveLocations.map((loc) => ({
      id: `live-${loc.user_id}`,
      type: "live",
      lat: Number(loc.latitude),
      lng: Number(loc.longitude),
      label: `Live • ${String(loc.user_id).slice(0, 6)}`,
    })),
    ...pins.map((pin) => ({
      id: `pin-${pin.id}`,
      type: "pin",
      lat: Number(pin.latitude),
      lng: Number(pin.longitude),
      label: pin.label || "Pin",
    })),
  ].filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));

  // Project lat/lng cleanly onto normalized [15%, 85%] SVG radar viewport
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const minLat = lats.length ? Math.min(...lats) : 0;
  const maxLat = lats.length ? Math.max(...lats) : 0;
  const minLng = lngs.length ? Math.min(...lngs) : 0;
  const maxLng = lngs.length ? Math.max(...lngs) : 0;

  const projectPoint = (lat, lng, idx) => {
    if (points.length === 1 || (maxLat - minLat < 0.0001 && maxLng - minLng < 0.0001)) {
      const offset = (idx % 3) * 6 - 6;
      return { x: 50 + offset, y: 50 - offset };
    }
    const xRatio = maxLng === minLng ? 0.5 : (lng - minLng) / (maxLng - minLng);
    const yRatio = maxLat === minLat ? 0.5 : (lat - minLat) / (maxLat - minLat);
    return {
      x: 16 + xRatio * 68,
      y: 84 - yRatio * 68,
    };
  };

  const focusPoint = points[0];

  return (
    <div className="relative overflow-hidden rounded-2xl border border-[var(--cu-border)] bg-[var(--cu-surface-elevated)]">
      <div className="flex items-center justify-between border-b border-[var(--cu-border)] px-3 py-2 text-[11px]">
        <span className="font-semibold text-[var(--cu-text)]">Group Coordinate Radar</span>
        {focusPoint && (
          <a
            href={`https://www.openstreetmap.org/?mlat=${focusPoint.lat}&mlon=${focusPoint.lng}#map=15/${focusPoint.lat}/${focusPoint.lng}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-[var(--cu-accent)] hover:underline"
          >
            OpenStreetMap
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      <div className="relative h-48 w-full bg-[radial-gradient(circle_at_center,rgba(0,158,104,0.12)_0%,transparent_70%)]">
        <svg viewBox="0 0 100 100" className="h-full w-full" preserveAspectRatio="none">
          <defs>
            <pattern id="cu-grid" width="12.5" height="12.5" patternUnits="userSpaceOnUse">
              <path
                d="M 12.5 0 L 0 0 0 12.5"
                fill="none"
                stroke="currentColor"
                strokeOpacity="0.08"
                strokeWidth="0.4"
              />
            </pattern>
          </defs>
          <rect width="100" height="100" fill="url(#cu-grid)" />
          <circle cx="50" cy="50" r="34" fill="none" stroke="currentColor" strokeOpacity="0.1" strokeWidth="0.5" strokeDasharray="2 2" />
          <circle cx="50" cy="50" r="18" fill="none" stroke="currentColor" strokeOpacity="0.12" strokeWidth="0.5" />
        </svg>

        {points.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4">
            <MapPin className="h-5 w-5 text-[var(--cu-text-subtle)]" />
            <p className="mt-1 text-xs text-[var(--cu-text-muted)]">No active shares or pins yet</p>
          </div>
        ) : (
          points.map((p, idx) => {
            const pos = projectPoint(p.lat, p.lng, idx);
            return (
              <div
                key={p.id}
                style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                className="absolute -translate-x-1/2 -translate-y-1/2 text-center"
                title={`${p.label} (${p.lat.toFixed(4)}, ${p.lng.toFixed(4)})`}
              >
                <span
                  className={
                    p.type === "live"
                      ? "inline-flex h-4 w-4 rounded-full bg-[var(--cu-accent)] ring-4 ring-[var(--cu-accent)]/25"
                      : "inline-flex h-4 w-4 rounded-full bg-amber-500 ring-4 ring-amber-500/25"
                  }
                />
                <span className="mt-0.5 block max-w-24 truncate rounded bg-[var(--cu-surface)]/95 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--cu-text)] shadow-xs border border-[var(--cu-border)]">
                  {p.label}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
