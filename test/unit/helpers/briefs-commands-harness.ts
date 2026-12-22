// The brief commands with every dependency faked, and what they sent and showed.

import type { ServiceView } from "@nimbus-dev/client";
import type { BriefCommandDeps } from "../../../src/briefs/commands.js";
import type { Logger } from "../../../src/logging.js";

const silentLog: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

export const svc = (id: string): ServiceView =>
  ({ id, declared: true, sources: [], repos: [], owners: [], notes: [] }) as unknown as ServiceView;

const BASE = { agentVersion: 1, generatedAt: 0, latencyMs: 1, gaps: [] };
export const FIRST_CONNECTION = { name: "first" };
export const SECOND_CONNECTION = { name: "second" };

interface Harness {
  deps: BriefCommandDeps;
  opened: Array<{ title: string; content: string }>;
  errors: string[];
  infos: string[];
  actions: string[];
  calls: Array<{ brief: string; params: unknown; meta: unknown }>;
  /** Every prompt shown, in order — one entry per showInputBox call. */
  prompts: string[];
  /** The `value` (prefill) each showInputBox call was given, same order as prompts. */
  prefills: Array<string | undefined>;
  /** The `validateInput` each showInputBox call was given, same order as prompts. */
  validators: Array<((v: string) => string | undefined) | undefined>;
  /** Every Quick Pick shown, as the labels it listed. */
  picks: string[][];
  /** Which label the next Quick Pick answers; undefined = Escape. */
  pickLabel: string | undefined;
  /** The namespace last remembered, or undefined if nothing was ever remembered. */
  remembered(): string | undefined;
  /** When true, showErrorMessage answers "Retry" once, then reverts to dismissing. */
  retryOnce: boolean;
  /** Runs between the first failed send and the retry, so a test can prove the
   *  retry uses the ORIGINALLY resolved args rather than re-deriving them. */
  onFirstFailure?: () => void;
}

export function harness(
  over: Partial<BriefCommandDeps> = {},
  fail?: Error,
  answers: Array<string | undefined> = [],
): Harness {
  const opened: Array<{ title: string; content: string }> = [];
  const errors: string[] = [];
  const infos: string[] = [];
  const actions: string[] = [];
  const calls: Array<{ brief: string; params: unknown; meta: unknown }> = [];
  const prompts: string[] = [];
  const prefills: Array<string | undefined> = [];
  const validators: Array<((v: string) => string | undefined) | undefined> = [];
  const pendingAnswers: Array<string | undefined> = [...answers];
  const picks: string[][] = [];
  let remembered: string | undefined;
  let offeredRetry = false;

  // Shared across every brief the harness stubs. The first call throws `fail` —
  // running onFirstFailure first, so a test can mutate ambient state (e.g. move
  // the cursor) between the failure and the retry — then clears it, so a retry
  // succeeds. This is independent of `h.retryOnce`, which only controls whether
  // showErrorMessage actually offers a retry to take.
  let activeFail = fail;
  const record =
    (brief: string, result: unknown) =>
    async (params: unknown, meta: unknown): Promise<unknown> => {
      calls.push({ brief, params, meta });
      if (activeFail !== undefined) {
        const err = activeFail;
        activeFail = undefined;
        h.onFirstFailure?.();
        throw err;
      }
      return result;
    };

  const deps: BriefCommandDeps = {
    briefs: () =>
      ({
        why: record("why", {
          ...BASE,
          kind: "why",
          query: { ref: "src/a.ts", line: 7 },
          subject: null,
          findings: [],
        }),
        ghost: record("ghost", {
          ...BASE,
          kind: "ghost",
          query: { file: "src/a.ts" },
          startEntityId: null,
          findings: [],
        }),
        conflicts: record("conflicts", {
          ...BASE,
          kind: "conflict",
          query: { file: "src/a.ts" },
          startEntityId: null,
          collisions: [],
        }),
        huddle: record("huddle", {
          ...BASE,
          kind: "huddle",
          query: { sinceMs: 1 },
          contributions: [],
        }),
        janitor: record("janitor", {
          ...BASE,
          kind: "janitor",
          query: { resourceRef: "svc/legacy", idleDays: 90 },
          idle: true,
          proposalSuppressed: false,
          cleanupAction: null,
          peersClear: 0,
          peersTouched: [],
        }),
        ownership: record("ownership", {
          ...BASE,
          kind: "ownership",
          query: { path: "src/pay.ts", service: null, itemUrl: null },
          target: null,
          parentDirectory: null,
          service: null,
          coverage: {
            lastPassAt: null,
            lastDurationMs: 0,
            rootsTotal: 0,
            rootsCovered: 0,
            rootsWithRemote: 0,
            filesCovered: 0,
            filesExcluded: 0,
            servicesBound: 0,
            ownersEmitted: 0,
            entitiesReaped: 0,
          },
        }),
        decisions: record("decisions", {
          ...BASE,
          kind: "decisions",
          query: { sinceMs: 1, service: "pay", minConfidence: 0.5, explain: false },
          entries: [],
          stats: {
            total: 0,
            pending: 0,
            extracted: 0,
            vetoed: 0,
            lastPassAt: null,
            truncatedSources: 0,
          },
        }),
        glossary: record("glossary", {
          ...BASE,
          kind: "glossary",
          query: { term: "ledger", limit: 20 },
          mode: "list",
          entries: [],
          matchedVia: null,
          suggestions: [],
          stats: {
            total: 0,
            pending: 0,
            vetoed: 0,
            manual: 0,
            lastPassAt: null,
            truncatedSources: 0,
          },
        }),
        changelog: record("changelog", {
          ...BASE,
          kind: "changelog",
          query: { sinceMs: 1, nowMs: 2, service: null },
          mergedPrs: [],
          deployments: [],
          incidentsOpened: [],
          incidentsResolved: [],
          counts: { mergedPrs: 0, deployments: 0, incidentsOpened: 0, incidentsResolved: 0 },
          indexTimedCount: 0,
          nonGithubMergedPrs: 0,
          truncatedCount: 0,
        }),
        preflight: record("preflight", {
          ...BASE,
          kind: "preflight",
          query: { ref: "release-1.4", namespace: "billing" },
          downstreams: [],
          anyFailed: false,
          anyIncomplete: false,
        }),
      }) as never,
    activeEditor: () => ({
      document: {
        getText: () => "",
        fileName: "/home/dev/proj/src/a.ts",
        languageId: "ts",
        uri: { scheme: "file" },
        lineAt: () => ({ text: "" }),
      },
      selection: {
        isEmpty: true,
        active: { line: 6, character: 0 },
        start: { line: 6, character: 0 },
        end: { line: 6, character: 0 },
      },
    }),
    roots: () => ["/home/dev/proj"],
    connection: () => FIRST_CONNECTION,
    repoRelative: async () => undefined,
    wordAtCursor: () => "cursorword",
    services: async () => ({
      repo: [svc("pay")],
      all: [svc("ledger"), svc("pay"), svc("auth")],
    }),
    now: () => 1_000_000,
    openReadonly: async (title, content) => {
      opened.push({ title, content });
    },
    namespaces: {
      recall: () => remembered,
      remember: async (_folder: string | undefined, ns: string) => {
        remembered = ns;
      },
    },
    defaultNamespace: () => "from-setting",
    window: {
      showErrorMessage: async (msg: string, _o?: unknown, ...items: string[]) => {
        errors.push(msg);
        actions.push(...items);
        if (h.retryOnce && !offeredRetry) {
          offeredRetry = true;
          return "Retry";
        }
        return undefined;
      },
      showInformationMessage: async (msg: string) => {
        infos.push(msg);
        return undefined;
      },
      showInputBox: async (opts?: {
        prompt?: string;
        value?: string;
        validateInput?: (v: string) => string | undefined;
      }) => {
        prompts.push(opts?.prompt ?? "");
        prefills.push(opts?.value);
        validators.push(opts?.validateInput);
        return pendingAnswers.shift();
      },
      showQuickPick: async (items: ReadonlyArray<{ label: string }>) => {
        picks.push(items.map((i) => i.label));
        return items.find((i) => i.label === h.pickLabel);
      },
    } as never,
    log: silentLog,
    ...over,
  };

  const h: Harness = {
    deps,
    opened,
    errors,
    infos,
    actions,
    calls,
    prompts,
    prefills,
    validators,
    picks,
    pickLabel: undefined,
    remembered: () => remembered,
    retryOnce: false,
  };
  return h;
}
