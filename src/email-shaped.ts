// Pure: the one e-mail-shape test. An e-mail address is never shown.

const SPACE = /\s/;

function isWordChar(c: string | undefined): boolean {
  return c !== undefined && c !== "@" && !SPACE.test(c);
}

/**
 * One linear pass, accepting exactly what `/[^\s@]+@[^\s@]+\.[^\s@]+/`
 * accepts without its backtracking: a non-space, non-`@` character, then
 * `@`, then a run of such characters holding a `.` that has at least one
 * run character on each side.
 */
function scan(s: string): boolean {
  let i = 0;
  while (i < s.length) {
    if (s[i] !== "@" || !isWordChar(s[i - 1])) {
      i++;
      continue;
    }
    const start = i + 1;
    let end = start;
    let dotSeen = false;
    while (isWordChar(s[end])) {
      // A `.` past the run's first character, followed by another one.
      if (dotSeen) return true;
      dotSeen = s[end] === "." && end > start;
      end++;
    }
    // The run stops at a space, an `@` or the end; resume there.
    i = end;
  }
  return false;
}

// Characters a renderer or a reader never sees: deleted, not spaced, so an address
// hidden by one still counts. A single class, no backtracking.
// Tab, newline and the like are real separators and stay.
const INVISIBLE = /(?![\t\n\v\f\r])[\p{Cc}\p{Cf}\u00a0\u2028\u2029]/gu;

/** True for an address as written, and for one that is only an address once invisible characters are deleted. */
export function isEmailShaped(s: string): boolean {
  return scan(s) || scan(s.replace(INVISIBLE, ""));
}

export function nameOr(name: string | null, fallback: string): string {
  if (name === null || name.trim() === "" || isEmailShaped(name)) return fallback;
  return name;
}
