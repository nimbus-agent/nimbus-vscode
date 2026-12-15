// Compact "x ago" relative time, shared by sidebar views. `now` is injected so
// callers/tests stay deterministic. Future timestamps (clock skew) read as
// "just now".
export function formatRelativeTime(now: number, timestamp: number): string {
  const deltaSec = Math.floor((now - timestamp) / 1000);
  if (deltaSec < 5) return "just now";
  if (deltaSec < 60) return `${deltaSec}s ago`;
  const min = Math.floor(deltaSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return `${day}d ago`;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const two = (n: number): string => String(n).padStart(2, "0");

/**
 * A future instant in the editor's local zone: `18:00` today, `tomorrow 09:00`
 * on the next local date, else `Mon 21 Dec 09:00`. A time not after `now` falls
 * back to `formatRelativeTime`.
 */
export function formatWallTime(now: number, ms: number): string {
  if (ms <= now) return formatRelativeTime(now, ms);
  const d = new Date(ms);
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return hm;
  const next = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (d.toDateString() === next.toDateString()) return `tomorrow ${hm}`;
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

/** `formatWallTime` followed by the ISO instant, for a tab; `unknown` for null. */
export function formatTabTime(now: number, ms: number | null): string {
  if (ms === null) return "unknown";
  return `${formatWallTime(now, ms)} (${new Date(ms).toISOString()})`;
}
