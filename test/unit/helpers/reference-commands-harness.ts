// Open Referenced Item over a fake editor, client and UI.

import { vi } from "vitest";
import {
  createOpenReference,
  type OpenReferenceDeps,
  type ReferenceClient,
} from "../../../src/reference-commands.js";
import type { TextEditorLike } from "../../../src/vscode-shim.js";

export const GITHUB = { service: "github", host: "github.com", repo: "o/r" };

export function editor(opts: {
  line: string;
  character?: number;
  selection?: string;
  languageId?: string;
  scheme?: string;
  fileName?: string;
}): TextEditorLike {
  return {
    document: {
      getText: (range?: unknown) => (range === undefined ? opts.line : (opts.selection ?? "")),
      fileName: opts.fileName ?? "/repo/a.ts",
      languageId: opts.languageId ?? "typescript",
      uri: { scheme: opts.scheme ?? "file" },
      lineAt: (line: number) => ({ text: line === 0 ? opts.line : "" }),
    },
    selection: {
      isEmpty: opts.selection === undefined,
      active: { line: 0, character: opts.character ?? 0 },
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    },
  };
}

export function fakeClient(over: Partial<ReferenceClient> = {}): ReferenceClient {
  return {
    itemsResolveUrl: vi.fn(async () => ({
      found: false as const,
      reason: "not_indexed" as const,
      service: null,
      fetchable: false,
    })),
    itemsResolveRef: vi.fn(async () => ({ found: false as const })),
    itemsFetch: vi.fn(async () => ({ status: "rate_limited" as const })),
    ...over,
  };
}

interface Harness {
  run: () => Promise<void>;
  info: Array<{ msg: string; items: string[] }>;
  warn: string[];
  opened: string[];
  picks: Array<Array<{ label: string; kind?: number }>>;
  progress: string[];
  transport: unknown[];
  logWarn: string[];
}

export function harness(opts: {
  client?: ReferenceClient | undefined;
  editor?: TextEditorLike | undefined;
  forge?: { service: string; host: string; repo: string } | undefined;
  infoClicks?: Array<string | undefined>;
  pick?: (items: ReadonlyArray<{ label: string }>) => { label: string } | undefined;
}): Harness & { forgeFor: ReturnType<typeof vi.fn> } {
  const h: Harness = {
    run: async () => undefined,
    info: [],
    warn: [],
    opened: [],
    picks: [],
    progress: [],
    transport: [],
    logWarn: [],
  };
  const clicks = [...(opts.infoClicks ?? [])];
  const forgeFor = vi.fn(async () => opts.forge);
  const deps: OpenReferenceDeps = {
    window: {
      showInformationMessage: async (msg: string, _o: unknown, ...items: string[]) => {
        h.info.push({ msg, items });
        return clicks.shift();
      },
      showWarningMessage: async (msg: string) => {
        h.warn.push(msg);
        return undefined;
      },
      showQuickPick: (async (items: readonly { label: string; kind?: number }[]) => {
        h.picks.push([...items]);
        return opts.pick?.(items);
      }) as OpenReferenceDeps["window"]["showQuickPick"],
      withProgress: (async (
        o: { title?: string },
        task: (p: unknown, t: unknown) => Promise<unknown>,
      ) => {
        h.progress.push(o.title ?? "");
        return task({ report: () => undefined }, {});
      }) as OpenReferenceDeps["window"]["withProgress"],
    },
    activeEditor: () => opts.editor,
    client: () => ("client" in opts ? opts.client : fakeClient()),
    forgeFor,
    openExternalUrl: async (url: string) => {
      h.opened.push(url);
    },
    noteTransportFailure: (e: unknown) => {
      h.transport.push(e);
    },
    log: {
      error: () => undefined,
      warn: (m: string) => {
        h.logWarn.push(m);
      },
      info: () => undefined,
      debug: () => undefined,
    },
  };
  h.run = createOpenReference(deps);
  return { ...h, forgeFor, run: h.run };
}

const URL_LINE = "// see https://github.com/o/r/pull/142 for context";
export const urlEditor = (): TextEditorLike => editor({ line: URL_LINE, character: 12 });
export const URL = "https://github.com/o/r/pull/142";

export function foundUrl(url: string | null) {
  return async () => ({
    found: true as const,
    item: { id: "i1", service: "github", type: "pr", title: "Fix it", url, modified_at: 1 },
    matchKind: "exact" as const,
  });
}
