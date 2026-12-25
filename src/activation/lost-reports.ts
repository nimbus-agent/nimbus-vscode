/**
 * Reports are virtual documents: their text lives in memory only. After a reload VS Code brings the tabs back
 * without it, and each says the file "cannot be found". They are closed when the extension starts.
 */
import { errMsg, type Logger } from "../logging.js";
import type { DisposableLike, MementoLike } from "../vscode-shim.js";

const KEY = "nimbus.openReports";
const MAX_TITLES = 50;

interface Tab {
  readonly label: string;
  readonly input: unknown;
}

export interface TabsApi<T extends Tab> {
  readonly window: {
    readonly tabGroups:
      | {
          readonly all: ReadonlyArray<{ readonly tabs: ReadonlyArray<T> }>;
          close(tabs: readonly T[]): PromiseLike<unknown>;
          onDidChangeTabs?(
            listener: (e: { readonly closed: readonly T[] }) => void,
          ): DisposableLike;
        }
      | undefined;
  };
}

function titles(state: MementoLike): string[] {
  const stored = state.get<unknown>(KEY);
  return Array.isArray(stored) ? stored.filter((t): t is string => typeof t === "string") : [];
}

/**
 * A rendered preview names no document, only a label, so the titles opened here are what identifies ours. Never
 * throws: a title that could not be stored must not keep the report from opening.
 */
export async function rememberReport(
  state: MementoLike,
  title: string,
  log?: Logger,
): Promise<void> {
  try {
    await state.update(
      KEY,
      [title, ...titles(state).filter((t) => t !== title)].slice(0, MAX_TITLES),
    );
  } catch (e) {
    log?.debug(`could not remember the open report: ${errMsg(e)}`);
  }
}

/** The label is one word, in the owner's language, then the file name: "Preview a.md", "[Preview] a.md". */
function previewOf(tab: Tab): string | undefined {
  const viewType = (tab.input as { viewType?: unknown } | undefined)?.viewType;
  if (typeof viewType !== "string" || !viewType.endsWith("markdown.preview")) return undefined;
  return /^\S+ (.+)$/s.exec(tab.label)?.[1];
}

/** Forgets a report when its last tab closes: a later preview of the owner's own file of that name is not ours. */
export function forgetClosedReports<T extends Tab>(
  api: TabsApi<T>,
  state: MementoLike,
  log: Logger,
): DisposableLike {
  const groups = api.window.tabGroups;
  const none = { dispose: () => undefined };
  return (
    groups?.onDidChangeTabs?.(({ closed }) => {
      const open = new Set(groups.all.flatMap((g) => g.tabs.map(previewOf)));
      const gone = new Set(closed.map(previewOf).filter((t) => !open.has(t)));
      const before = titles(state);
      const left = before.filter((t) => !gone.has(t));
      if (left.length === before.length) return;
      Promise.resolve(state.update(KEY, left)).catch((e: unknown) => {
        log.debug(`could not forget the closed report: ${errMsg(e)}`);
      });
    }) ?? none
  );
}

function schemeOf(uri: unknown): string {
  const scheme = (uri as { scheme?: unknown } | undefined)?.scheme;
  return typeof scheme === "string" ? scheme : "";
}

function isLost(tab: Tab, opened: readonly string[]): boolean {
  const input = (tab.input ?? {}) as { uri?: unknown; original?: unknown };
  // Read by shape, not by class: a text tab has `uri`, a diff has `original`, a webview has `viewType`.
  if (schemeOf(input.uri).startsWith("nimbus-") || schemeOf(input.original).startsWith("nimbus-")) {
    return true;
  }
  const title = previewOf(tab);
  return title !== undefined && opened.includes(title);
}

/** Call once, at activation, before anything can open a report: every tab of ours is then a leftover. */
export async function closeLostReports<T extends Tab>(
  api: TabsApi<T>,
  state: MementoLike,
  log: Logger,
): Promise<void> {
  try {
    const groups = api.window.tabGroups;
    const opened = titles(state);
    const lost = (groups?.all ?? []).flatMap((g) => g.tabs.filter((t) => isLost(t, opened)));
    // Before the wait below: a report opened during it is remembered in the new list.
    const cleared = opened.length > 0 ? state.update(KEY, undefined) : undefined;
    if (lost.length > 0) await groups?.close(lost);
    await cleared;
  } catch (e) {
    log.debug(`could not close the reports left from before the reload: ${errMsg(e)}`);
  }
}
