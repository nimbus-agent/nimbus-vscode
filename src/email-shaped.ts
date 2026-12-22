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

/**
 * True for a word holding `@` and later a `.` with a character on each side of
 * both: looser than {@link isEmailShaped}, since the parts may hold more `@`s.
 */
export function hasLooseAddress(s: string): boolean {
  return s.split(/\s+/).some((word) => {
    const at = word.indexOf("@", 1);
    return at !== -1 && word.lastIndexOf(".", word.length - 2) >= at + 2;
  });
}

export function nameOr(name: string | null, fallback: string): string {
  if (name === null || name.trim() === "" || isEmailShaped(name)) return fallback;
  return name;
}

export const ADDRESS_PLACEHOLDER = "(an address)";

// An address spread out with spaces next to its `@` and dots: `dana @ example . com`.
// Labels after a dot are lowercase and the last is letters only, so a sentence's
// end (`@ops. Check`) is not taken for one. Bounded quantifiers keep it linear.
const LOCAL = String.raw`[^\s@]{1,64}`;
const GAP = String.raw`[ \t]{0,3}`;
const DOT = String.raw`${GAP}\.${GAP}`;
const DOMAIN = "[A-Za-z0-9-]{1,63}";
const LABEL = `${DOT}[a-z0-9-]{1,63}`;
const LAST_LABEL = `${DOT}[a-z]{2,24}(?![A-Za-z0-9-])`;
const SPACED_ADDRESS = new RegExp(
  `${LOCAL}${GAP}@${GAP}${DOMAIN}(?:${LABEL}){0,3}${LAST_LABEL}`,
  "g",
);
const INVISIBLE = /\p{Cf}/gu;

/**
 * `text` with every e-mail address replaced by `(an address)`: one written as a
 * word, one hidden by an invisible character, and one spread out with spaces
 * around its `@` and dots. Line breaks and everything else are kept.
 */
export function redactAddresses(text: string): string {
  return text
    .replace(INVISIBLE, "")
    .replace(/\S+/g, (w) => (isEmailShaped(w) ? ADDRESS_PLACEHOLDER : w))
    .replace(SPACED_ADDRESS, ADDRESS_PLACEHOLDER);
}
