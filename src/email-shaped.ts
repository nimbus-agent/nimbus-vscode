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

// The owner rule is that an address is never shown, so one split by whitespace or an
// invisible character counts too: the second scan runs with every whitespace, control and
// format character deleted. A single class, no backtracking.
const SPLITTERS = /[\s\p{Cc}\p{Cf}]/gu;

/** True for an address as written, and for one that is only an address once whitespace and invisible characters are deleted. */
export function isEmailShaped(s: string): boolean {
  return scan(s) || scan(s.replace(SPLITTERS, ""));
}

export function nameOr(name: string | null, fallback: string): string {
  if (name === null || name.trim() === "" || isEmailShaped(name)) return fallback;
  return name;
}
