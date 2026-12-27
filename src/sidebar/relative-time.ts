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

/**
 * How long until a coming instant: `in 40s`, `in 9m`, `in 2h`, `in 3d`. An
 * instant that is not after `now` reads `due now`: something scheduled for a
 * time already reached is waiting to run, it did not happen "just now".
 */
export function formatTimeUntil(now: number, timestamp: number): string {
  const deltaSec = Math.ceil((timestamp - now) / 1000);
  // NaN, an unreadable instant, is due now too.
  if (Number.isNaN(deltaSec) || deltaSec <= 0) return "due now";
  if (deltaSec < 60) return `in ${deltaSec}s`;
  const min = Math.floor(deltaSec / 60);
  if (min < 60) return `in ${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `in ${hr}h`;
  return `in ${Math.floor(hr / 24)}d`;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const two = (n: number): string => String(n).padStart(2, "0");

/** False for NaN, an infinity, or a number outside the `Date` range. */
export const isValidInstant = (ms: number): boolean => !Number.isNaN(new Date(ms).getTime());

/**
 * A future instant in the editor's local zone: `18:00` today, `tomorrow 09:00`
 * on the next local date, else `Mon 21 Dec 09:00`. A time not after `now` falls
 * back to `formatRelativeTime`. An invalid instant reads `unknown`.
 */
export function formatWallTime(now: number, ms: number): string {
  if (!isValidInstant(ms)) return "unknown";
  if (ms <= now) return formatRelativeTime(now, ms);
  const d = new Date(ms);
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return hm;
  const next = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (d.toDateString() === next.toDateString()) return `tomorrow ${hm}`;
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

/** `formatWallTime` followed by the ISO instant, for a tab; `unknown` for null or an invalid instant. */
export function formatTabTime(now: number, ms: number | null): string {
  if (ms === null || !isValidInstant(ms)) return "unknown";
  return `${formatWallTime(now, ms)} (${new Date(ms).toISOString()})`;
}

/**
 * A past (or any) instant as a date and time in the editor's local zone, never
 * relative: `Mon 14 Dec 07:30`. An invalid instant reads `unknown`.
 */
export function formatLocalDateTime(ms: number): string {
  if (!isValidInstant(ms)) return "unknown";
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** `YYYY-MM-DD` of an instant in the editor's local zone; undefined for an invalid instant. */
export function localDateStamp(ms: number): string | undefined {
  if (!isValidInstant(ms)) return undefined;
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const AGE_DAY_MS = 86_400_000;

/** An age in the largest whole unit, from "today" up to years. */
export function formatAge(deltaMs: number): string {
  if (deltaMs < 0) return "in the future";
  const days = Math.floor(deltaMs / AGE_DAY_MS);
  if (days < 1) return "today";
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (days < 365) {
    const m = Math.floor(days / 30);
    return `${m} month${m === 1 ? "" : "s"} ago`;
  }
  const y = Math.floor(days / 365);
  return `${y} year${y === 1 ? "" : "s"} ago`;
}
