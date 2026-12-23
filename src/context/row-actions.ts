import { safeExternalUrl, safeRepoPath } from "../branch/safety.js";
import { resolveContained } from "../scm/contain-path.js";
import type { SignalRow, SignalSection } from "./signals.js";

// What a panel row does when clicked, decided by the HOST when it collects the
// row and kept on the host. The webview is untrusted input: it only ever sees a
// row's slot key and posts that key back, so the most a misbehaving webview can
// do is trigger an action the host already chose to offer. No URL, path or
// repository root crosses to it.

export type RowAction =
  | { readonly kind: "url"; readonly url: string }
  /**
   * `line` is zero-based; `relPath` is checked again at the click. `symbol`, a
   * code item's name, is looked for just below `line` (see symbolLine).
   */
  | {
      readonly kind: "file";
      readonly root: string;
      readonly relPath: string;
      readonly line: number;
      readonly symbol?: string;
    }
  | { readonly kind: "connector"; readonly serviceId: string }
  | { readonly kind: "command"; readonly id: string; readonly args?: readonly unknown[] };

export interface WireSignalRow {
  readonly label: string;
  readonly detail?: string;
  readonly iconId?: string;
  readonly actionKey?: string;
}

export type WireSignalSection = Omit<SignalSection, "rows"> & {
  readonly rows: readonly WireSignalRow[];
};

/**
 * A row's key is its slot, not a token: identical sections must render
 * byte-identical HTML, or the webview's repaint dedupe would rewrite the panel
 * — losing keyboard focus and re-announcing rows — on every cursor move. The
 * generation travels separately, so a slot key alone never resolves a stale row.
 */
export function actionKey(sectionId: string, rowIndex: number): string {
  return `${sectionId}:${rowIndex}`;
}

function toWireRow(row: SignalRow, key: string): WireSignalRow {
  // Destructured, never copied field by field: an absent optional must stay an
  // absent key (exactOptionalPropertyTypes), and `action` must not ride along.
  const { action, ...rest } = row;
  return action === undefined ? rest : { ...rest, actionKey: key };
}

export function toWireSection(section: SignalSection): WireSignalSection {
  return {
    ...section,
    rows: section.rows.map((row, i) => toWireRow(row, actionKey(section.id, i))),
  };
}

export function urlAction(raw: string | null | undefined): RowAction | undefined {
  const url = safeExternalUrl(raw);
  return url === undefined ? undefined : { kind: "url", url };
}

/**
 * The index's `excerptStartLine` is one-based, like every Gateway line number
 * here (see toOneBased in ../briefs/params.ts); VS Code's are zero-based.
 * Anything that is not a safe integer of at least 1 opens the top of the file.
 */
export function lineFromIndex(raw: unknown): number {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw - 1 : 0;
}

/** How many lines below an excerpt's start symbolLine looks for the symbol. */
export const SYMBOL_SCAN_LINES = 12;

/**
 * The zero-based line to put the cursor on for a code item: the first line at
 * or below `from`, within SYMBOL_SCAN_LINES, that names `symbol` as a whole
 * word, else `from` itself. `excerptStartLine` is where the index's excerpt
 * STARTS, not the symbol: measured on a real 12.7.4 index (2026-12-14), 370 of
 * 515 symbols in this repository sit exactly 6 lines below it, and those near
 * the top of a file fewer, since the excerpt cannot start before line 1. So the
 * line alone opens 6 lines above the function; the name, looked for in that
 * window, lands on it. When the file has changed since indexing and the name
 * is not in the window, the declaration of it nearest that line, anywhere in
 * the file, is used instead.
 *
 * With no `from` (the caller knows the symbol but no line) the window is
 * skipped, since the top of a file holds imports and comments that name it: the
 * first declaration, else the first mention, else the top.
 */
export function symbolLine(
  lineAt: (n: number) => string,
  lineCount: number,
  from: number | undefined,
  symbol: string | undefined,
): number {
  const start = Math.min(Math.max(0, from ?? 0), Math.max(0, lineCount - 1));
  if (symbol === undefined || !/^[\w$]+$/.test(symbol)) return start;
  const escaped = symbol.replaceAll("$", String.raw`\$`);
  const word = new RegExp(String.raw`(^|[^\w$])${escaped}(?![\w$])`);
  const mention = (end: number): number | undefined => {
    for (let n = start; n < Math.min(lineCount, end); n++) {
      if (word.test(lineAt(n))) return n;
    }
    return undefined;
  };
  const near = from === undefined ? undefined : mention(start + SYMBOL_SCAN_LINES + 1);
  if (near !== undefined) return near;
  // Not there: the file has changed since it was indexed. Its declaration
  // nearest the indexed line, anywhere in the file, rather than any mention,
  // which a call or an import would be.
  const decl = new RegExp(
    String.raw`\b(?:function\*?|class|interface|type|enum|const|let|var|def|fn|struct|trait|func)\s+${escaped}(?![\w$])`,
  );
  let best: number | undefined;
  for (let n = 0; n < lineCount; n++) {
    if (
      decl.test(lineAt(n)) &&
      (best === undefined || Math.abs(n - start) < Math.abs(best - start))
    ) {
      best = n;
    }
  }
  return best ?? (from === undefined ? mention(lineCount) : undefined) ?? start;
}

export interface ActionTable {
  /** A full render: replaces every key with this generation's. */
  render(generation: number, sections: readonly SignalSection[]): void;
  /** One late section: replaces that section's keys, for the current generation only. */
  section(generation: number, section: SignalSection): void;
  /** The panel is paused, hidden or gone: nothing painted before may act. */
  clear(): void;
  resolve(generation: number, key: string): RowAction | undefined;
}

export function createActionTable(): ActionTable {
  let generation: number | undefined;
  const map = new Map<string, RowAction>();

  const add = (section: SignalSection): void => {
    const prefix = `${section.id}:`;
    for (const key of map.keys()) if (key.startsWith(prefix)) map.delete(key);
    section.rows.forEach((row, i) => {
      if (row.action !== undefined) map.set(actionKey(section.id, i), row.action);
    });
  };

  return {
    render(gen, sections) {
      generation = gen;
      map.clear();
      for (const s of sections) add(s);
    },
    section(gen, section) {
      if (gen !== generation) return;
      add(section);
    },
    clear() {
      generation = undefined;
      map.clear();
    },
    resolve(gen, key) {
      return gen === generation ? map.get(key) : undefined;
    },
  };
}

export interface RowActionDeps {
  executeCommand(id: string, ...args: unknown[]): Promise<unknown>;
  openExternal(url: string): Promise<boolean>;
  realpath(p: string): Promise<string | undefined>;
  /**
   * Opens a file at a zero-based line, clamped to the document — or, given a
   * symbol, at that symbol just below it (symbolLine).
   */
  openFile(absPath: string, line: number, symbol?: string): Promise<void>;
  revealConnector(serviceId: string): Promise<void>;
  warn(message: string): void;
}

const NOT_INSIDE = "Nimbus: that file is no longer inside this repository.";

/**
 * Runs an action the host built. Every check made when the row was built is
 * made again here: the row may be a cached one, and a symlink can be swapped
 * between the render and the click.
 */
export async function runRowAction(action: RowAction, deps: RowActionDeps): Promise<void> {
  switch (action.kind) {
    case "command":
      await deps.executeCommand(action.id, ...(action.args ?? []));
      return;
    case "connector":
      await deps.revealConnector(action.serviceId);
      return;
    case "url": {
      const url = safeExternalUrl(action.url);
      if (url === undefined) {
        deps.warn("Nimbus: that link is not a web address — not opened.");
        return;
      }
      if (!(await deps.openExternal(url))) deps.warn("Nimbus: the browser could not be opened.");
      return;
    }
    case "file": {
      const abs = safeRepoPath(action.root, action.relPath);
      if (abs === undefined) {
        deps.warn(NOT_INSIDE);
        return;
      }
      const { where, target } = await resolveContained(deps.realpath, action.root, abs);
      if (where === "secret") {
        deps.warn("Nimbus: that file looks like a secret — not opened.");
        return;
      }
      if (where !== "ok" || target === undefined) {
        deps.warn(NOT_INSIDE);
        return;
      }
      await deps.openFile(target, action.line, action.symbol);
      return;
    }
  }
}
