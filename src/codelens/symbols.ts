/**
 * Which symbols get an "Ask Nimbus" lens, and how a lens finds its function
 * again when clicked. Pure: the adapter (real-code-lens.ts) converts VS Code's
 * DocumentSymbol / SymbolInformation results into `SymbolNode`s first.
 *
 * Lines are zero-based and inclusive throughout; the attachment adds one.
 */

export type FunctionKind = "function" | "method" | "constructor";
export type SymbolKindName = FunctionKind | "other";

export interface SymbolNode {
  readonly name: string;
  readonly kind: SymbolKindName;
  /** The parent symbol's name ("" at top level) — a provider's `containerName` for the flat shape. */
  readonly container: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly children: readonly SymbolNode[];
}

export interface FunctionCandidate {
  readonly name: string;
  readonly kind: FunctionKind;
  readonly container: string;
  readonly startLine: number;
  readonly endLine: number;
}

/** What a lens carries: an address, never text — the click reads the live buffer. */
export interface LensArg extends FunctionCandidate {
  /** The document's fsPath; the provider is registered for `file` scheme only. */
  readonly path: string;
}

const FUNCTION_KINDS: ReadonlySet<string> = new Set<FunctionKind>([
  "function",
  "method",
  "constructor",
]);

function isFunctionKind(kind: unknown): kind is FunctionKind {
  return typeof kind === "string" && FUNCTION_KINDS.has(kind);
}

function contains(outer: FunctionCandidate, inner: FunctionCandidate): boolean {
  return outer.startLine <= inner.startLine && inner.endLine <= outer.endLine;
}

/**
 * Every function-kind symbol at any depth, minus those inside another
 * function's range. The rule is geometric, not structural, so the flat
 * SymbolInformation shape — which carries no parentage — gets the same answer
 * as the tree. Containment is inclusive: of two identical ranges the first is
 * kept, never neither.
 */
export function collectCandidates(nodes: readonly SymbolNode[]): FunctionCandidate[] {
  const all: FunctionCandidate[] = [];
  const walk = (list: readonly SymbolNode[]): void => {
    for (const node of list) {
      if (isFunctionKind(node.kind)) {
        all.push({
          name: node.name,
          kind: node.kind,
          container: node.container,
          startLine: node.startLine,
          endLine: node.endLine,
        });
      }
      walk(node.children);
    }
  };
  walk(nodes);
  // Start ascending, then longest first, so an enclosing function is always
  // kept before anything it contains. Array.prototype.sort is stable.
  all.sort((x, y) => x.startLine - y.startLine || y.endLine - x.endLine);
  const kept: FunctionCandidate[] = [];
  for (const candidate of all) {
    if (!kept.some((k) => contains(k, candidate))) kept.push(candidate);
  }
  return kept;
}

/**
 * The function containing `line`. Candidates never nest, but two can share a
 * boundary line (`} function b() {`); there the later-starting one wins, since
 * that line is where it begins.
 */
export function enclosingFunction(
  candidates: readonly FunctionCandidate[],
  line: number,
): FunctionCandidate | undefined {
  let best: FunctionCandidate | undefined;
  for (const candidate of candidates) {
    if (candidate.startLine <= line && line <= candidate.endLine) {
      if (best === undefined || candidate.startLine > best.startLine) best = candidate;
    }
  }
  return best;
}

/**
 * The function a (possibly stale) lens was drawn for, in the symbols as they
 * are now. Keyed on container, name and kind. Overlapping the recorded range
 * comes first (nearest start, ties to the earlier); else a key that is unique
 * in the file is the same function moved; else nothing — attaching nothing
 * beats attaching the wrong code.
 */
export function rematch(
  candidates: readonly FunctionCandidate[],
  recorded: FunctionCandidate,
): FunctionCandidate | undefined {
  const keyed = candidates.filter(
    (c) =>
      c.name === recorded.name && c.kind === recorded.kind && c.container === recorded.container,
  );
  const overlapping = keyed.filter(
    (c) => c.startLine <= recorded.endLine && recorded.startLine <= c.endLine,
  );
  let best: FunctionCandidate | undefined;
  for (const candidate of overlapping) {
    const distance = Math.abs(candidate.startLine - recorded.startLine);
    if (
      best === undefined ||
      distance < Math.abs(best.startLine - recorded.startLine) ||
      (distance === Math.abs(best.startLine - recorded.startLine) &&
        candidate.startLine < best.startLine)
    ) {
      best = candidate;
    }
  }
  if (best !== undefined) return best;
  return keyed.length === 1 ? keyed[0] : undefined;
}

/**
 * Lines `startLine`…`endLine` of `text`, each with its own line ending (so a
 * CRLF file stays CRLF), the last line's included when it has one. An end past
 * the last line clamps to the end of the text.
 */
export function wholeLines(text: string, startLine: number, endLine: number): string {
  let from = 0;
  for (let line = 0; line < startLine; line++) {
    const nl = text.indexOf("\n", from);
    if (nl < 0) return "";
    from = nl + 1;
  }
  let to = from;
  for (let line = startLine; line <= endLine; line++) {
    const nl = text.indexOf("\n", to);
    if (nl < 0) return text.slice(from);
    to = nl + 1;
  }
  return text.slice(from, to);
}

function isLine(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * The lens command is registered, so any extension can invoke it with
 * anything; only a well-formed address gets through.
 */
export function parseLensArg(value: unknown): LensArg | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const { path, name, kind, container, startLine, endLine } = v;
  if (typeof path !== "string" || path.length === 0) return undefined;
  if (typeof name !== "string" || typeof container !== "string") return undefined;
  if (!isFunctionKind(kind) || !isLine(startLine) || !isLine(endLine)) return undefined;
  if (endLine < startLine) return undefined;
  return { path, name, kind, container, startLine, endLine };
}

export type WriteLevel = "workspaceFolder" | "workspace" | "global";

/**
 * Where the toggle writes: the most specific level that currently decides the
 * value, so a workspace override cannot turn the toggle into a silent no-op.
 * The folder level only when the read was scoped to a resource — an unscoped
 * inspect() never reports one, and an unscoped folder-level write throws.
 */
export function pickWriteLevel(
  inspected: { workspaceFolderValue?: unknown; workspaceValue?: unknown } | undefined,
  scoped: boolean,
): WriteLevel {
  if (scoped && inspected?.workspaceFolderValue !== undefined) return "workspaceFolder";
  if (inspected?.workspaceValue !== undefined) return "workspace";
  return "global";
}
