// Editor context → brief parameters.
//
// The one invariant this module exists to hold: an absolute path never becomes
// a parameter. A repo-relative ref is more useful to the Gateway than a bare
// basename, and it carries no home directory — but when no workspace root
// matches, the basename is the safe floor.

export interface EditorTarget {
  /** Already relative — the output of toRelativeRef. */
  ref: string;
  /** Zero-based, as VS Code reports the cursor line. */
  line: number;
}

function normalise(p: string): string {
  return p.replaceAll("\\", "/");
}

function basename(p: string): string {
  const segments = normalise(p).split("/");
  return segments.at(-1) ?? p;
}

/**
 * Windows drive-letter ("C:/...") or UNC ("//host/share/...") paths only —
 * the two shapes where the filesystem itself is case-insensitive. A plain
 * POSIX path is left as-is: on a case-sensitive filesystem "/work/Proj" and
 * "/work/proj" are different directories, and folding them together would
 * let an unrelated project's file match this one's workspace root.
 */
function comparisonPath(p: string): string {
  const isWindowsStyle = /^[a-z]:\//i.test(p) || p.startsWith("//");
  return isWindowsStyle ? p.toLowerCase() : p;
}

/** Whether two paths name the same file, by the same casing rule `rootFor` uses. */
export function sameFile(a: string, b: string): boolean {
  return comparisonPath(normalise(a)) === comparisonPath(normalise(b));
}

/**
 * The workspace root containing `fileName`, returned in the ORIGINAL casing the
 * caller passed in, or undefined when none matches. Longest root first: with
 * nested folders open the innermost is the useful one, and a shorter parent
 * would otherwise win by appearing earlier.
 *
 * Compares case-insensitively only for Windows drive-letter/UNC paths, because
 * there the editor's fileName and the workspace folder can disagree on
 * drive-letter case ("C:/" vs "c:/") even though the filesystem is the same.
 * POSIX paths compare case-sensitively, matching the filesystem they name.
 */
export function rootFor(fileName: string, roots: readonly string[]): string | undefined {
  const file = comparisonPath(normalise(fileName));
  const sorted = [...roots].sort((a, b) => normalise(b).length - normalise(a).length);
  for (const root of sorted) {
    const n = normalise(root);
    const prefix = comparisonPath(n.endsWith("/") ? n : `${n}/`);
    if (file.startsWith(prefix)) return root;
  }
  return undefined;
}

export function toRelativeRef(fileName: string, roots: readonly string[]): string {
  const file = normalise(fileName);
  const root = rootFor(fileName, roots);
  if (root === undefined) return basename(file);
  const n = normalise(root);
  // Slice from the ORIGINAL string so real casing survives — the Gateway's
  // index may be case-sensitive.
  return file.slice((n.endsWith("/") ? n : `${n}/`).length);
}

/**
 * VS Code counts lines from 0; editor gutters, git blame, and every "file:line"
 * a human reads count from 1. Everything that leaves this module — the RPC
 * parameter and the egress manifest alike — goes through here, so the number in
 * the modal, the number in the rendered brief, and the number in the gutter can
 * never disagree.
 *
 * VERIFIED 1-based against a live Gateway (2026-08-10), not assumed. The typed
 * client says only `line?: number`, so this was settled by probing
 * `agentsWhyPeek` — which shares WhyParams — against a file whose adjacent
 * lines have different commits: `ops-commands.ts` 1-based line 2 is uniquely
 * `caec0e0`, lines 1 and 3 are `475d24b`. Querying line 2 returned `caec0e0`,
 * and `subject.lineNo` echoed 2. Passing VS Code's 0-based value straight
 * through would have made every `why` answer about the line above.
 */
export function toOneBased(line: number): number {
  return line + 1;
}

export function whyParams(t: EditorTarget): { ref: string; line: number } {
  return { ref: t.ref, line: toOneBased(t.line) };
}

export function fileParams(t: EditorTarget): { file: string } {
  return { file: t.ref };
}

/** What the Janitor prompt collects. `idleDays` omitted = the Gateway's default. */
export interface JanitorTarget {
  resourceRef: string;
  idleDays?: number;
}

/**
 * Deliberately NOT relativised: a resource ref is often not a file at all
 * ("svc/legacy-billing"), so putting it through toRelativeRef would corrupt it.
 * The prompt prefills a relative ref; anything else the user types is their
 * choice, and the gate's manifest shows it — with a leak warning if it carries
 * an absolute path — before it is sent.
 */
export function janitorParams(t: JanitorTarget): { resourceRef: string; idleDays?: number } {
  return {
    resourceRef: t.resourceRef,
    ...(t.idleDays !== undefined ? { idleDays: t.idleDays } : {}),
  };
}

export function preflightParams(t: { ref: string; namespace: string }): {
  ref: string;
  namespace: string;
} {
  return { ref: t.ref, namespace: t.namespace };
}

const MAX_GLOSSARY_TERM_CHARS = 64;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point
const GLOSSARY_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * A glossary term the Gateway accepts from this extension: 1-64 characters,
 * single line, no control characters. The caller trims first; a term with
 * surrounding spaces is not rewritten here.
 */
export function isGlossaryTerm(s: string): boolean {
  return s.length > 0 && s.length <= MAX_GLOSSARY_TERM_CHARS && !GLOSSARY_CONTROL_CHARS.test(s);
}

const EPIC_REF_MAX = 1024;
const CONTROL_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * An epic reference the way the Gateway reads it (trimmed, 1–1,024 characters),
 * and stricter: a single line with no control characters.
 */
export function validateEpicRef(
  raw: string,
): { ok: true; epicRef: string } | { ok: false; reason: string } {
  const epicRef = raw.trim();
  if (epicRef.length === 0) return { ok: false, reason: "Enter an epic reference." };
  if (epicRef.length > EPIC_REF_MAX) {
    return { ok: false, reason: `An epic reference is at most ${EPIC_REF_MAX} characters.` };
  }
  if (CONTROL_CHARS.test(epicRef)) {
    return { ok: false, reason: "An epic reference is a single line of plain text." };
  }
  return { ok: true, epicRef };
}
