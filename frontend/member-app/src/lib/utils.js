export function cn(...classes) {
  return classes.filter(Boolean).join(" ");
}

export function getInitials(nameOrEmail) {
  if (!nameOrEmail || typeof nameOrEmail !== "string") {
    return "CU";
  }
  const clean = nameOrEmail.trim();
  const parts = clean.split(/[\s@._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

export function formatMessageTime(isoDate) {
  if (!isoDate) return "";
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatDayLabel(isoDate) {
  if (!isoDate) return "";
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) return "Today";

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return "Yesterday";

  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

export function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function extractApiError(error, fallback = "Something went wrong") {
  if (!error) return fallback;

  if (error?.response) {
    const serverMsg = error.response.data?.message;
    if (typeof serverMsg === "string" && serverMsg.trim()) {
      return serverMsg;
    }
    return `${fallback} (HTTP ${error.response.status})`;
  }

  if (error?.code === "ECONNABORTED") {
    return "Request timed out while waiting for the backend service.";
  }

  if (error?.code === "ERR_NETWORK" || error?.request) {
    const base = error?.config?.baseURL || "";
    return `Network or CORS policy error reaching ${base || "the backend service"} — verify the container is up and permits origin ${window.location.origin}.`;
  }

  return error?.message || fallback;
}
