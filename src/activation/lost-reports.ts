/**
 * Reports are virtual documents: their text lives in memory only. After a reload VS Code brings the tabs back
 * without it, and each says the file "cannot be found". They are closed when the extension starts.
 */
import { errMsg, type Logger } from "../logging.js";
import type { MementoLike } from "../vscode-shim.js";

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
        }
      | undefined;
  };
}

function titles(state: MementoLike): string[] {
  const stored = state.get<unknown>(KEY);
  return Array.isArray(stored) ? stored.filter((t): t is string => typeof t === "string") : [];
}

/** A rendered preview names no document, only a label, so the titles opened here are what identifies ours. */
export async function rememberReport(state: MementoLike, title: string): Promise<void> {
  await state.update(
    KEY,
    [title, ...titles(state).filter((t) => t !== title)].slice(0, MAX_TITLES),
  );
}

function schemeOf(uri: unknown): string {
  const scheme = (uri as { scheme?: unknown } | undefined)?.scheme;
  return typeof scheme === "string" ? scheme : "";
}

function isLost(tab: Tab, opened: readonly string[]): boolean {
  const input = (tab.input ?? {}) as { uri?: unknown; original?: unknown; viewType?: unknown };
  // Read by shape, not by class: a text tab has `uri`, a diff has `original`, a webview has `viewType`.
  if (schemeOf(input.uri).startsWith("nimbus-") || schemeOf(input.original).startsWith("nimbus-")) {
    return true;
  }
  return (
    typeof input.viewType === "string" &&
    input.viewType.endsWith("markdown.preview") &&
    opened.some((title) => tab.label.endsWith(` ${title}`))
  );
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
