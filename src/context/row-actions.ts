import { safeExternalUrl } from "../branch/safety.js";
import type { SignalRow, SignalSection } from "./signals.js";

// What a panel row does when clicked, decided by the HOST when it collects the
// row and kept on the host. The webview is untrusted input: it only ever sees a
// row's slot key and posts that key back, so the most a misbehaving webview can
// do is trigger an action the host already chose to offer. No URL, path or
// repository root crosses to it.

export type RowAction =
  | { readonly kind: "url"; readonly url: string }
  /** `line` is zero-based; `relPath` is checked again at the click. */
  | {
      readonly kind: "file";
      readonly root: string;
      readonly relPath: string;
      readonly line: number;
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
  const { action, command: _command, ...rest } = row;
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
    for (const key of [...map.keys()]) if (key.startsWith(prefix)) map.delete(key);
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
