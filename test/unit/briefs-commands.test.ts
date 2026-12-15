import type { ServiceView } from "@nimbus-dev/client";
import { describe, expect, test } from "vitest";
import { type BriefCommandDeps, createBriefCommands } from "../../src/briefs/commands.js";
import { EgressCancelled } from "../../src/egress/gated-client.js";
import type { Logger } from "../../src/logging.js";

const silentLog: Logger = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
} as unknown as Logger;

const svc = (id: string): ServiceView =>
  ({ id, declared: true, sources: [], repos: [], owners: [], notes: [] }) as unknown as ServiceView;

const BASE = { agentVersion: 1, generatedAt: 0, latencyMs: 1, gaps: [] };
const FIRST_CONNECTION = { name: "first" };
const SECOND_CONNECTION = { name: "second" };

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

function harness(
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

describe("brief commands", () => {
  // The fixture editor's cursor sits on active.line 6 (VS Code, 0-based), which
  // is line 7 in the gutter and therefore line 7 on the wire.
  test("why reads the cursor line and sends a repo-relative, 1-based ref", async () => {
    const h = harness();
    await createBriefCommands(h.deps).why();
    expect(h.calls[0]?.brief).toBe("why");
    expect(h.calls[0]?.params).toEqual({ ref: "src/a.ts", line: 7 });
  });

  test("the manifest names the same line the params carry", async () => {
    const h = harness();
    await createBriefCommands(h.deps).why();
    const sent = h.calls[0]?.meta as { files: Array<{ name: string }> } | undefined;
    expect(sent?.files[0]?.name).toBe("src/a.ts:7");
  });

  test("why prefers pre-resolved args over the active editor", async () => {
    const h = harness();
    await createBriefCommands(h.deps).why({ ref: "src/other.ts", line: 99 });
    expect(h.calls[0]?.params).toEqual({ ref: "src/other.ts", line: 100 });
  });

  test("the manifest names the path and says contents are not sent", async () => {
    const h = harness();
    await createBriefCommands(h.deps).ghost();
    expect(h.calls[0]?.meta).toEqual({
      action: "Who knew this code? (agents.ghost)",
      files: [{ name: "src/a.ts", note: "the extension sends this path, not the file's contents" }],
      omissions: [],
    });
  });

  test("ownership sends the repo-relative path, not the workspace-relative one", async () => {
    const h = harness({
      repoRelative: async (f) => (f === "/home/dev/proj/src/a.ts" ? "src/pay.ts" : undefined),
    });
    await createBriefCommands(h.deps).ownership();
    expect(h.calls[0]?.brief).toBe("ownership");
    expect(h.calls[0]?.params).toEqual({ path: "src/pay.ts" });
    expect(h.calls[0]?.meta).toEqual({
      action: "Who owns this? (agents.ownership)",
      files: [
        { name: "src/pay.ts", note: "the extension sends this path, not the file's contents" },
      ],
      omissions: [],
    });
    expect(h.opened[0]?.title).toBe("Nimbus — Who owns this?.md");
  });

  test("ownership falls back to the workspace-relative path outside a repository", async () => {
    const h = harness();
    await createBriefCommands(h.deps).ownership();
    expect(h.calls[0]?.params).toEqual({ path: "src/a.ts" });
  });

  test("ownership without an editor asks for a file and sends nothing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).ownership();
    expect(h.calls).toEqual([]);
    expect(h.infos).toEqual(['Nimbus: Open a file to run "Who owns this?".']);
  });

  describe("ownership hands its owners on", () => {
    function recordingLog(): { log: Logger; debugs: string[]; errors: string[] } {
      const debugs: string[] = [];
      const errors: string[] = [];
      const log = {
        error: (m: string) => errors.push(m),
        warn: () => undefined,
        info: () => undefined,
        debug: (m: string) => debugs.push(m),
      } as unknown as Logger;
      return { log, debugs, errors };
    }

    test("a successful brief calls onOwnership once, with the brief, after the tab opens", async () => {
      const seen: unknown[] = [];
      const order: string[] = [];
      const h = harness({
        onOwnership: (b) => {
          order.push("hand-on");
          seen.push(b);
        },
        openReadonly: async () => {
          order.push("open");
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(order).toEqual(["open", "hand-on"]);
      expect(seen).toHaveLength(1);
      expect((seen[0] as { kind: string }).kind).toBe("ownership");
    });

    test("cancelled at the gate does not call onOwnership", async () => {
      const seen: unknown[] = [];
      const h = harness({ onOwnership: (b) => seen.push(b) }, new EgressCancelled());
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
    });

    test("a Gateway error does not call onOwnership", async () => {
      const seen: unknown[] = [];
      const h = harness({ onOwnership: (b) => seen.push(b) }, new Error("boom"));
      await createBriefCommands(h.deps).ownership();
      expect(h.errors).toHaveLength(1);
      expect(seen).toEqual([]);
    });

    test("a rejecting open does not call onOwnership", async () => {
      const seen: unknown[] = [];
      const h = harness({
        onOwnership: (b) => seen.push(b),
        openReadonly: async () => {
          throw new Error("no tab");
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
    });

    test("a throwing onOwnership is logged at debug without its text and raises no notification", async () => {
      const rec = recordingLog();
      const h = harness({
        log: rec.log,
        onOwnership: () => {
          throw new Error("secret-detail");
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(h.opened).toHaveLength(1);
      expect(h.errors).toEqual([]);
      expect(h.actions).toEqual([]);
      expect(rec.errors).toEqual([]);
      expect(rec.debugs.length).toBeGreaterThan(0);
      expect(rec.debugs.join("\n")).not.toContain("secret-detail");
    });

    test("a reconnect while the tab opens skips the hand-off, so old owners are not written back", async () => {
      const seen: unknown[] = [];
      const rec = recordingLog();
      let live: unknown = FIRST_CONNECTION;
      const h = harness({
        log: rec.log,
        connection: () => live,
        onOwnership: (b) => seen.push(b),
        openReadonly: async () => {
          live = SECOND_CONNECTION;
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
      expect(h.errors).toEqual([]);
      expect(h.infos).toEqual([]);
      expect(rec.debugs.some((m) => m.includes("connection changed"))).toBe(true);
    });

    test("a disconnect while the tab opens skips the hand-off too", async () => {
      const seen: unknown[] = [];
      let live: unknown = FIRST_CONNECTION;
      const h = harness({
        connection: () => live,
        onOwnership: (b) => seen.push(b),
        openReadonly: async () => {
          live = undefined;
        },
      });
      await createBriefCommands(h.deps).ownership();
      expect(seen).toEqual([]);
    });

    test("a Retry sent on a new connection hands off when that connection is still live", async () => {
      const seen: unknown[] = [];
      let live: unknown = FIRST_CONNECTION;
      const h = harness(
        { connection: () => live, onOwnership: (b) => seen.push(b) },
        new Error("boom"),
      );
      h.retryOnce = true;
      h.onFirstFailure = () => {
        live = SECOND_CONNECTION;
      };
      await createBriefCommands(h.deps).ownership();
      expect(h.calls).toHaveLength(2);
      expect(seen).toHaveLength(1);
    });

    test("without onOwnership the brief behaves as before", async () => {
      const h = harness();
      await createBriefCommands(h.deps).ownership();
      expect(h.opened).toHaveLength(1);
    });
  });

  test("decisions with an arg sends that service and shows no picker", async () => {
    const h = harness();
    await createBriefCommands(h.deps).decisions({ service: "pay" });
    expect(h.picks).toEqual([]);
    expect(h.calls[0]?.brief).toBe("decisions");
    expect(h.calls[0]?.params).toEqual({ service: "pay" });
    expect(h.calls[0]?.meta).toEqual({
      action: "Decisions here (agents.decisions)",
      files: [],
      inputs: ["service: pay"],
      omissions: [],
    });
    expect(h.opened[0]?.title).toBe("Nimbus — Decisions here.md");
  });

  test("changelog lists the repo's services first, then the rest without duplicates, then All services", async () => {
    const h = harness();
    h.pickLabel = "ledger";
    await createBriefCommands(h.deps).changelog();
    expect(h.picks).toEqual([["pay", "ledger", "auth", "All services"]]);
    expect(h.calls[0]?.brief).toBe("changelog");
    expect(h.calls[0]?.params).toEqual({ service: "ledger" });
  });

  test("picking All services sends {} and the manifest says service: all", async () => {
    const h = harness();
    h.pickLabel = "All services";
    await createBriefCommands(h.deps).decisions();
    expect(h.calls[0]?.params).toEqual({});
    expect(h.calls[0]?.meta).toEqual({
      action: "Decisions here (agents.decisions)",
      files: [],
      inputs: ["service: all"],
      omissions: [],
    });
  });

  test("Escape at the service picker sends nothing", async () => {
    const h = harness();
    await createBriefCommands(h.deps).changelog();
    expect(h.calls).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  test("never offers a catalog id the Gateway would refuse", async () => {
    const h = harness({
      services: async () => ({
        repo: [svc(""), svc("pay")],
        all: [svc("x".repeat(65)), svc("bad\u0007id"), svc("ok\nline"), svc("x".repeat(64))],
      }),
    });
    await createBriefCommands(h.deps).decisions();
    expect(h.picks).toEqual([["pay", "x".repeat(64), "All services"]]);
  });

  test("without a catalog the picker still offers All services alone", async () => {
    const h = harness({ services: async () => undefined });
    h.pickLabel = "All services";
    await createBriefCommands(h.deps).decisions();
    expect(h.picks).toEqual([["All services"]]);
    expect(h.calls[0]?.params).toEqual({});
  });

  test("a service brief needs no editor", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).changelog({ service: "pay" });
    expect(h.calls[0]?.params).toEqual({ service: "pay" });
  });

  describe("glossary", () => {
    const withSelection = (text: string): Partial<BriefCommandDeps> => ({
      activeEditor: () => ({
        document: {
          getText: () => text,
          fileName: "/home/dev/proj/src/a.ts",
          languageId: "ts",
          uri: { scheme: "file" },
          lineAt: () => ({ text: "" }),
        },
        selection: {
          isEmpty: false,
          active: { line: 1, character: 0 },
          start: { line: 0, character: 0 },
          end: { line: 1, character: 0 },
        },
      }),
    });

    test("an arg sends that term with no prompt", async () => {
      const h = harness();
      await createBriefCommands(h.deps).glossary({ term: "ledger" });
      expect(h.prompts).toEqual([]);
      expect(h.calls[0]?.brief).toBe("glossary");
      expect(h.calls[0]?.params).toEqual({ term: "ledger" });
      expect(h.calls[0]?.meta).toEqual({
        action: "What does this mean? (agents.glossary)",
        files: [],
        inputs: ["term: ledger"],
        omissions: [],
      });
    });

    test("a single-line selection is trimmed and sent without a prompt", async () => {
      const h = harness(withSelection("  ledger  "));
      await createBriefCommands(h.deps).glossary();
      expect(h.prompts).toEqual([]);
      expect(h.calls[0]?.params).toEqual({ term: "ledger" });
    });

    test("a two-line selection opens the input box prefilled with the word at the cursor", async () => {
      const h = harness(withSelection("a\nb"), undefined, ["idem"]);
      await createBriefCommands(h.deps).glossary();
      expect(h.prefills).toEqual(["cursorword"]);
      expect(h.calls[0]?.params).toEqual({ term: "idem" });
    });

    test("the input box rejects a term the Gateway-side rule would refuse", async () => {
      const h = harness({}, undefined, [undefined]);
      await createBriefCommands(h.deps).glossary();
      const validate = h.validators[0];
      expect(validate?.("x".repeat(65))).toBeDefined();
      expect(validate?.("ok term")).toBeUndefined();
      expect(validate?.("")).toBeUndefined();
    });

    test("an empty submit sends {} and the manifest says the whole glossary", async () => {
      const h = harness({}, undefined, [""]);
      await createBriefCommands(h.deps).glossary();
      expect(h.calls[0]?.params).toEqual({});
      expect(h.calls[0]?.meta).toEqual({
        action: "What does this mean? (agents.glossary)",
        files: [],
        inputs: ["term: (whole glossary)"],
        omissions: [],
      });
    });

    test("Escape sends nothing", async () => {
      const h = harness({}, undefined, [undefined]);
      await createBriefCommands(h.deps).glossary();
      expect(h.calls).toEqual([]);
      expect(h.opened).toEqual([]);
    });

    test("with no editor the input box has no prefill", async () => {
      const h = harness(
        { activeEditor: () => undefined, wordAtCursor: () => undefined },
        undefined,
        ["x"],
      );
      await createBriefCommands(h.deps).glossary();
      expect(h.prefills).toEqual([undefined]);
      expect(h.calls[0]?.params).toEqual({ term: "x" });
    });
  });

  test("huddle needs no editor and sends no files", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).huddle();
    expect(h.calls[0]?.brief).toBe("huddle");
    expect(h.calls[0]?.meta).toEqual({
      action: "Team huddle (agents.huddle)",
      files: [],
      omissions: [],
    });
  });

  test("a file-scoped brief without an editor tells the user instead of throwing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).conflicts();
    expect(h.calls).toEqual([]);
    expect(h.infos[0]).toContain("Open a file");
  });

  test("a disconnected client is reported, not thrown", async () => {
    const h = harness({ briefs: () => undefined });
    await createBriefCommands(h.deps).why();
    expect(h.errors[0]).toContain("not connected");
  });

  test("the result opens in a read-only tab named for the brief", async () => {
    const h = harness();
    await createBriefCommands(h.deps).conflicts();
    expect(h.opened[0]?.title).toBe("Nimbus — Who else is touching this?.md");
    expect(h.opened[0]?.content).toContain("Nobody else is touching `src/a.ts`");
  });

  test("cancelling at the gate is silent", async () => {
    const h = harness({}, new EgressCancelled());
    await createBriefCommands(h.deps).why();
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  test("a failure surfaces the message verbatim and offers Retry", async () => {
    const h = harness({}, new Error("gateway: no index for that repo"));
    await createBriefCommands(h.deps).why();
    expect(h.errors[0]).toContain("gateway: no index for that repo");
    expect(h.actions).toContain("Retry");
  });

  test("a post-send failure does not report the brief as failed", async () => {
    const logErrors: string[] = [];
    const h = harness({
      log: {
        error: (m: string) => logErrors.push(m),
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
      } as unknown as Logger,
      openReadonly: async () => {
        throw new Error("tab failed to open");
      },
    });
    await createBriefCommands(h.deps).why();
    // The send itself succeeded — this must not look like a send failure: no
    // "failed" message, no Retry offered (a retry here would re-send an
    // already-successful brief). The failure is logged instead.
    expect(h.errors).toEqual([]);
    expect(h.actions).toEqual([]);
    expect(logErrors[0]).toContain("tab failed to open");
  });

  test("Retry re-runs with the same resolved args, so nothing is re-derived", async () => {
    const seen: unknown[] = [];
    let attempts = 0;
    // Answer "Retry" once, then dismiss, so the recursion terminates.
    const h = harness({
      window: {
        showErrorMessage: async (_m: string, _o?: unknown, ...items: string[]) =>
          items.includes("Retry") && attempts < 2 ? "Retry" : undefined,
        showInformationMessage: async () => undefined,
      } as never,
      briefs: () =>
        ({
          why: async (params: unknown) => {
            attempts += 1;
            seen.push(params);
            throw new Error("boom");
          },
        }) as never,
    });
    await createBriefCommands(h.deps).why({ ref: "src/a.ts", line: 3 });
    expect(attempts).toBe(2);
    expect(seen).toEqual([
      { ref: "src/a.ts", line: 4 },
      { ref: "src/a.ts", line: 4 },
    ]);
  });
});

describe("janitor", () => {
  test("sends the prompted resource ref and idle days", async () => {
    const h = harness({}, undefined, ["svc/legacy", "30"]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls[0]?.brief).toBe("janitor");
    expect(h.calls[0]?.params).toEqual({ resourceRef: "svc/legacy", idleDays: 30 });
  });

  test("a blank idleDays omits the parameter", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls[0]?.params).toEqual({ resourceRef: "svc/legacy" });
  });

  test("the resource prompt prefills the active editor's relative ref", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.prefills[0]).toBe("src/a.ts");
  });

  test("no editor means no prefill, not a crash", async () => {
    const h = harness({ activeEditor: () => undefined }, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.prefills[0]).toBeUndefined();
    expect(h.calls[0]?.params).toEqual({ resourceRef: "svc/legacy" });
  });

  test("dismissing the first prompt sends nothing and shows no error", async () => {
    const h = harness({}, undefined, [undefined]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  // showInputBox returns undefined for Escape and "" for Enter-on-blank. Those
  // mean opposite things here, and collapsing them would send a brief the user
  // was trying to cancel — with no modal to catch it if they ticked
  // "Always send Agent Briefs here".
  test("escaping the idle-days prompt cancels instead of sending the default", async () => {
    const h = harness({}, undefined, ["svc/legacy", undefined]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("idleDays rejects anything that is not a positive whole number", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    const validate = h.validators[1];
    expect(validate?.("")).toBeUndefined();
    expect(validate?.("30")).toBeUndefined();
    expect(validate?.("-5")).toBeTypeOf("string");
    expect(validate?.("2.5")).toBeTypeOf("string");
    expect(validate?.("0")).toBeTypeOf("string");
    expect(validate?.("abc")).toBeTypeOf("string");
  });

  test("idleDays rejects a digit string too long to be a safe integer", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    const validate = h.validators[1];
    // Matches POSITIVE_INT (all digits, no leading zero) but Number() of it
    // loses precision — must not be forwarded to the IPC payload.
    expect(validate?.("99999999999999999999")).toBeTypeOf("string");
  });

  test("the manifest names the resource, not a file path", async () => {
    const h = harness({}, undefined, ["svc/legacy", ""]);
    await createBriefCommands(h.deps).janitor();
    expect(h.calls[0]?.meta).toEqual({
      action: "Is this idle? (agents.janitor)",
      files: [
        { name: "svc/legacy", note: "the extension sends this path, not the file's contents" },
      ],
      omissions: [],
    });
  });
});

describe("preflight", () => {
  test("a prefill puts the branch in the ref prompt", async () => {
    const h = harness({}, undefined, ["feat/x", "billing"]);
    await createBriefCommands(h.deps).preflight({ ref: "feat/x" });
    expect(h.prefills[0]).toBe("feat/x");
    expect(h.calls[0]?.params).toEqual({ ref: "feat/x", namespace: "billing" });
  });

  test("a prefill does not stop an emptied answer from cancelling", async () => {
    const h = harness({}, undefined, [""]);
    await createBriefCommands(h.deps).preflight({ ref: "feat/x" });
    expect(h.calls).toEqual([]);
  });

  test("with no prefill the ref prompt starts empty", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.prefills[0]).toBeUndefined();
  });

  test("sends the prompted ref and namespace", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.calls[0]?.params).toEqual({ ref: "release-1.4", namespace: "billing" });
  });

  test("an empty namespace cancels rather than sending a guess", async () => {
    const h = harness({}, undefined, ["release-1.4", ""]);
    await createBriefCommands(h.deps).preflight();
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("the namespace prompt prefills the setting when nothing is remembered", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.prefills[1]).toBe("from-setting");
  });

  test("a remembered namespace beats the setting", async () => {
    const h = harness(
      { namespaces: { recall: () => "remembered-ns", remember: async () => undefined } },
      undefined,
      ["release-1.4", "billing"],
    );
    await createBriefCommands(h.deps).preflight();
    expect(h.prefills[1]).toBe("remembered-ns");
  });

  test("the namespace is remembered only after the send succeeds", async () => {
    const failed = harness({}, new Error("gateway down"), ["release-1.4", "billing"]);
    await createBriefCommands(failed.deps).preflight();
    expect(failed.remembered()).toBeUndefined();

    const ok = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(ok.deps).preflight();
    expect(ok.remembered()).toBe("billing");
  });

  test("dismissing the ref prompt cancels before the namespace is ever asked for", async () => {
    const h = harness({}, undefined, [undefined]);
    await createBriefCommands(h.deps).preflight();
    expect(h.prompts).toEqual(["Ref to pre-flight (branch, tag or commit)"]);
    expect(h.calls).toEqual([]);
    expect(h.errors).toEqual([]);
  });

  test("a disconnected client is reported, and nothing is remembered or opened", async () => {
    const h = harness({ briefs: () => undefined }, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.errors).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(h.remembered()).toBeUndefined();
    expect(h.opened).toEqual([]);
  });

  test("a successful pre-flight opens its rendered result", async () => {
    const h = harness({}, undefined, ["release-1.4", "billing"]);
    await createBriefCommands(h.deps).preflight();
    expect(h.opened).toEqual([
      {
        title: "Nimbus — Safe to deploy?.md",
        content:
          "No failures reported for `release-1.4` in `billing`.\n\nNo downstreams answered, so nothing was actually checked.",
      },
    ]);
  });
});

describe("a brief whose send yields nothing opens no tab", () => {
  // Each brief has its own `brief === undefined` return. Without it, a
  // disconnected or cancelled send hands `undefined` to the renderer, which
  // throws inside afterSend — and afterSend LOGS "succeeded but the follow-up
  // failed", a false claim about a send that never happened. `opened` alone
  // cannot tell the two apart (a throwing renderer opens nothing either way),
  // so these tests also assert that nothing reached the error log.
  function recordingLog(): { log: Logger; errors: string[] } {
    const errors: string[] = [];
    const log = {
      error: (m: string) => errors.push(m),
      warn: () => undefined,
      info: () => undefined,
      debug: () => undefined,
    } as unknown as Logger;
    return { log, errors };
  }

  test("ghost without an editor asks for a file and sends nothing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).ghost();
    expect(h.calls).toEqual([]);
    expect(h.infos).toEqual(['Nimbus: Open a file to run "Who knew this code?".']);
  });

  test("ghost while disconnected reports it, opens nothing and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ briefs: () => undefined, log: rec.log });
    await createBriefCommands(h.deps).ghost();
    expect(h.errors).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("ghost on success opens the rendered knowledge-holder brief", async () => {
    const h = harness();
    await createBriefCommands(h.deps).ghost();
    expect(h.opened).toEqual([
      {
        title: "Nimbus — Who knew this code?.md",
        content: "No knowledge-holder signals found for `src/a.ts` in the local index.",
      },
    ]);
  });

  test("conflicts cancelled at the gate is silent, opens nothing and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ log: rec.log }, new EgressCancelled());
    await createBriefCommands(h.deps).conflicts();
    expect(h.calls.map((c) => c.brief)).toEqual(["conflicts"]);
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("huddle cancelled at the gate is silent, opens nothing and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ log: rec.log }, new EgressCancelled());
    await createBriefCommands(h.deps).huddle();
    expect(h.calls.map((c) => c.brief)).toEqual(["huddle"]);
    expect(h.errors).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("why without an editor asks for a file and sends nothing", async () => {
    const h = harness({ activeEditor: () => undefined });
    await createBriefCommands(h.deps).why();
    expect(h.calls).toEqual([]);
    expect(h.infos).toEqual(['Nimbus: Open a file to run "Why is this here?".']);
  });

  test("janitor while disconnected reports it after the prompts and logs no failure", async () => {
    const rec = recordingLog();
    const h = harness({ briefs: () => undefined, log: rec.log }, undefined, ["svc/legacy", "30"]);
    await createBriefCommands(h.deps).janitor();
    expect(h.prompts).toHaveLength(2);
    expect(h.errors).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(h.opened).toEqual([]);
    expect(rec.errors).toEqual([]);
  });

  test("huddle on success opens the rendered brief", async () => {
    const h = harness();
    await createBriefCommands(h.deps).huddle();
    expect(h.opened).toEqual([
      { title: "Nimbus — Team huddle.md", content: "Nothing to huddle about in this window." },
    ]);
  });
});

describe("retry", () => {
  // The parent design promises Retry "re-runs the command with the same
  // pre-resolved args, so nothing is re-prompted for". Prompting inside the
  // retry wrapper would make a user re-answer to retry a send they already
  // authorised.
  test("retrying a failed preflight re-sends without re-prompting", async () => {
    const h = harness({}, new Error("gateway down"), ["release-1.4", "billing"]);
    h.retryOnce = true;
    await createBriefCommands(h.deps).preflight();
    expect(h.prompts).toHaveLength(2);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.params).toEqual({ ref: "release-1.4", namespace: "billing" });
  });

  test("retrying why answers about the line it originally resolved", async () => {
    let line = 6;
    const h = harness(
      {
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
            active: { line, character: 0 },
            start: { line, character: 0 },
            end: { line, character: 0 },
          },
        }),
      },
      new Error("gateway down"),
    );
    h.retryOnce = true;
    h.onFirstFailure = () => {
      line = 40;
    };
    await createBriefCommands(h.deps).why();
    expect(h.calls[1]?.params).toEqual({ ref: "src/a.ts", line: 7 });
  });
});
