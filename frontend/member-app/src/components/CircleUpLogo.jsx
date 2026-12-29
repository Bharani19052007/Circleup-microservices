import { cn } from "../lib/utils";

export function CircleUpLogo({ size = 34, showWordmark = false, className = "" }) {
  return (
    <div className={cn("inline-flex items-center gap-2.5 select-none", className)}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 40 40"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="cu-emblem-grad" x1="4" y1="4" x2="36" y2="36" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#00B87A" />
            <stop offset="100%" stopColor="#007F56" />
          </linearGradient>
        </defs>
        <rect x="2" y="2" width="36" height="36" rx="12" fill="url(#cu-emblem-grad)" />
        <path
          d="M20 9.5C14.2 9.5 9.5 14.2 9.5 20C9.5 22.1 10.1 24 11.2 25.6L9.8 30.2L14.6 28.8C16.2 29.9 18 30.5 20 30.5C25.8 30.5 30.5 25.8 30.5 20"
          stroke="white"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M22.5 13.5L27 9M27 9H23M27 9V13"
          stroke="#D6F5E4"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="20" cy="20" r="3" fill="white" />
      </svg>
      {showWordmark && (
        <span className="text-lg font-bold tracking-tight text-[var(--cu-text)]">
          Circle<span className="text-[var(--cu-accent)]">Up</span>
        </span>
      )}
    </div>
  );
}
