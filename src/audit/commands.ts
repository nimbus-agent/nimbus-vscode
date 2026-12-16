import type {
  ConsentDecision,
  ConsentHistoryParams,
  NimbusClient,
  ToolCallLogEntry,
} from "@nimbus-dev/client";

import { pickSession } from "../sessions/pick.js";
import { type SessionSummary, sessionPayloadOf } from "../sidebar/sessions.js";
import {
  type CancellationTokenLike,
  PROGRESS_LOCATION_NOTIFICATION,
  type WindowApi,
} from "../vscode-shim.js";
import {
  approvalWindows,
  DECISION_FILTERS,
  renderApprovalHistory,
  shouldContinuePaging,
} from "./approvals.js";
import { type AuditVerb, describeAuditError } from "./errors.js";
import {
  isTruncatedSentinel,
  mentionsFile,
  noMatchMessage,
  renderToolCalls,
  type ToolCallScope,
  toolCallsTitle,
} from "./tool-calls.js";

// "Show Approval History…", "Show Tool Calls…" and "Verify Audit Chain" over
// injected deps. Every read here is the Gateway's audit store and reaches no
// model, so none of it goes through the pre-flight gate.

export type AuditClientLike = Pick<
  NimbusClient,
  "auditConsentHistory" | "auditToolCalls" | "auditVerify"
>;

export interface ActiveFile {
  relative: string;
  absolute: string;
  basename: string;
}

export interface AuditCommandDeps {
  window: WindowApi;
  client: () => AuditClientLike | undefined;
  currentSessionId: () => string | undefined;
  /** The active editor, when it is a `file:` document inside workspace folder 0. */
  activeFile: () => ActiveFile | undefined;
  listSessions: () => Promise<SessionSummary[]>;
  openMarkdown: (title: string, content: string) => Promise<void>;
  noteTransportFailure: (e: unknown) => void;
  log: { warn(m: string): void; debug(m: string): void };
  now: () => number;
  caseInsensitivePaths: boolean;
}

export type AuditCommandId =
  | "nimbus.showApprovalHistory"
  | "nimbus.showToolCalls"
  | "nimbus.verifyAuditChain";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const DAY_MS = 86_400_000;

const APPROVAL_PAGE = 100;
const APPROVAL_CAP = 1_000;
const SESSION_PAGE = 100;
const SESSION_CAP = 500;
const FILE_PAGE = 1_000;
const FILE_CAP = 2_000;
const FILE_WINDOW_MS = 7 * DAY_MS;
const RECENT_PAGE = 100;

type Cursor = { calledAt: number; id: number };

type ResolvedScope = { scope: ToolCallScope; absolute: string };

/** Runs `task` with a flag that turns true once the user cancels the notification. */
async function withCancelFlag<R>(
  token: CancellationTokenLike,
  task: (cancelled: () => boolean) => Promise<R>,
): Promise<R> {
  let cancelled = false;
  const sub = token.onCancellationRequested(() => {
    cancelled = true;
  });
  try {
    return await task(() => cancelled);
  } finally {
    sub.dispose();
  }
}

export function createAuditCommands(
  deps: AuditCommandDeps,
): Record<AuditCommandId, (node?: unknown) => Promise<void>> {
  const info = (text: string): void => {
    void deps.window.showInformationMessage(text, {});
  };

  /** Connected check before any prompt, then the shared error mapping. */
  const frame =
    (verb: AuditVerb, body: (client: AuditClientLike, node: unknown) => Promise<void>) =>
    async (node?: unknown): Promise<void> => {
      const client = deps.client();
      if (client === undefined) {
        void deps.window.showErrorMessage(NOT_CONNECTED);
        return;
      }
      try {
        await body(client, node);
      } catch (e) {
        const note = describeAuditError(e, verb);
        void deps.window.showErrorMessage(note.text);
        deps.log.warn(note.text);
        if (note.transport) deps.noteTransportFailure(e);
      }
    };

  const readApprovals = (
    client: AuditClientLike,
    base: ConsentHistoryParams,
  ): Promise<
    { decisions: ConsentDecision[]; moreOnGateway: boolean; partial: boolean } | undefined
  > =>
    Promise.resolve(
      deps.window.withProgress(
        {
          location: PROGRESS_LOCATION_NOTIFICATION,
          title: "Reading approval history…",
          cancellable: true,
        },
        (_progress, token) =>
          withCancelFlag(token, async (cancelled) => {
            const decisions: ConsentDecision[] = [];
            let cursor: { id: number } | undefined;
            for (;;) {
              if (cancelled()) return undefined;
              const page = await client.auditConsentHistory(
                cursor === undefined ? base : { ...base, cursor },
              );
              if (cancelled()) return undefined;
              decisions.push(...page.decisions);
              const held = decisions.length;
              if (
                !shouldContinuePaging(page, cursor?.id, held, APPROVAL_CAP) ||
                page.nextCursor === null
              ) {
                const moreOnGateway = held >= APPROVAL_CAP && page.hasMore;
                // Stopped with more reported and below the cap: a null cursor,
                // an empty page or a cursor that did not move.
                const partial = held < APPROVAL_CAP && page.hasMore;
                return { decisions: decisions.slice(0, APPROVAL_CAP), moreOnGateway, partial };
              }
              cursor = page.nextCursor;
            }
          }),
      ),
    );

  const fetchPagedToolCalls = async (
    client: AuditClientLike,
    base: { sessionId: string; limit: number } | { since: number; limit: number },
    cap: number,
    cancelled: () => boolean,
  ): Promise<{ calls: ToolCallLogEntry[]; capHit: boolean; partial: boolean } | undefined> => {
    const calls: ToolCallLogEntry[] = [];
    // The client documents no page order, so paging takes no
    // direction: it follows any cursor it has not sent before.
    const seen = new Set<string>();
    let cursor: Cursor | undefined;
    const done = (capHit: boolean, partial: boolean) => ({
      calls: calls.slice(0, cap),
      capHit,
      partial,
    });
    for (;;) {
      if (cancelled()) return undefined;
      const page = await client.auditToolCalls(cursor === undefined ? base : { ...base, cursor });
      if (cancelled()) return undefined;
      calls.push(...page.toolCalls);
      if (!page.hasMore) return done(false, false);
      if (calls.length >= cap) return done(true, false);
      const next = page.nextCursor;
      if (next === null || page.toolCalls.length === 0) return done(false, true);
      const key = `${next.calledAt}:${next.id}`;
      if (seen.has(key)) return done(false, true);
      seen.add(key);
      cursor = next;
    }
  };

  const readToolCalls = (
    client: AuditClientLike,
    scope: ToolCallScope,
  ): Promise<{ calls: ToolCallLogEntry[]; capHit: boolean; partial: boolean } | undefined> =>
    Promise.resolve(
      deps.window.withProgress(
        {
          location: PROGRESS_LOCATION_NOTIFICATION,
          title: "Reading tool calls…",
          cancellable: true,
        },
        (_progress, token) =>
          withCancelFlag(token, async (cancelled) => {
            if (scope.kind === "recent") {
              const page = await client.auditToolCalls({ limit: RECENT_PAGE });
              return cancelled()
                ? undefined
                : { calls: page.toolCalls, capHit: false, partial: false };
            }
            // `since` is fixed once, so every page reads the same window.
            const base =
              scope.kind === "session"
                ? { sessionId: scope.sessionId, limit: SESSION_PAGE }
                : { since: deps.now() - FILE_WINDOW_MS, limit: FILE_PAGE };
            const cap = scope.kind === "session" ? SESSION_CAP : FILE_CAP;
            return await fetchPagedToolCalls(client, base, cap, cancelled);
          }),
      ),
    );

  /**
   * The scope from a Sessions row, else a Quick Pick; `undefined` stops
   * quietly. A file scope carries the absolute path seen at pick time.
   */
  const resolveScope = async (node: unknown): Promise<ResolvedScope | undefined> => {
    // `sessionPayloadOf` drops an empty id, which would then fall through to
    // the picker; an empty id is the Gateway's "no session" filter, so refuse.
    if (typeof node === "object" && node !== null) {
      const payload = (node as { payload?: unknown }).payload;
      if (
        typeof payload === "object" &&
        payload !== null &&
        (payload as { sessionId?: unknown }).sessionId === ""
      ) {
        return undefined;
      }
    }
    const fromRow = sessionPayloadOf(node);
    if (fromRow !== undefined) {
      return { scope: { kind: "session", sessionId: fromRow.sessionId }, absolute: "" };
    }

    const current = deps.currentSessionId();
    const file = deps.activeFile();
    type ScopeItem = { label: string; pick: () => Promise<ResolvedScope | undefined> };
    const plain = (scope: ToolCallScope): ResolvedScope => ({ scope, absolute: "" });
    const items: ScopeItem[] = [];
    if (current !== undefined && current !== "") {
      items.push({
        label: "The current chat session",
        pick: async () => plain({ kind: "session", sessionId: current }),
      });
    }
    items.push({
      label: "A session…",
      pick: async () => {
        const sessions = await deps.listSessions();
        if (sessions.length === 0) {
          info("Nimbus: no sessions yet.");
          return undefined;
        }
        const chosen = await pickSession(deps.window, sessions, deps.now());
        if (chosen === undefined || chosen.sessionId === "") return undefined;
        return plain({ kind: "session", sessionId: chosen.sessionId });
      },
    });
    if (file !== undefined) {
      items.push({
        label: "Calls mentioning this file",
        pick: async () => ({
          scope: { kind: "file", relative: file.relative, basename: file.basename },
          absolute: file.absolute,
        }),
      });
    }
    items.push({ label: "All recent calls", pick: async () => plain({ kind: "recent" }) });
    const chosen = await deps.window.showQuickPick(items, { placeHolder: "Show tool calls for…" });
    return chosen === undefined ? undefined : chosen.pick();
  };

  return {
    "nimbus.showApprovalHistory": frame("show approval history", async (client) => {
      const window = await deps.window.showQuickPick(approvalWindows(deps.now()), {
        placeHolder: "Approval decisions from…",
      });
      if (window === undefined) return;
      const filter = await deps.window.showQuickPick(DECISION_FILTERS, {
        placeHolder: "Which decisions?",
      });
      if (filter === undefined) return;
      const base: ConsentHistoryParams = { limit: APPROVAL_PAGE };
      if (window.sinceMs !== undefined) base.sinceMs = window.sinceMs;
      if (filter.decision !== undefined) base.decision = filter.decision;
      const result = await readApprovals(client, base);
      if (result === undefined) return;
      if (result.decisions.length === 0) {
        info("Nimbus: no approval decisions in that window.");
        return;
      }
      await deps.openMarkdown(
        "Approval history.md",
        renderApprovalHistory({
          decisions: result.decisions,
          filterLabel: `${window.label} · ${filter.label}`,
          readAt: deps.now(),
          moreOnGateway: result.moreOnGateway,
          partial: result.partial,
        }),
      );
    }),

    "nimbus.showToolCalls": frame("show tool calls", async (client, node) => {
      const resolved = await resolveScope(node);
      if (resolved === undefined) return;
      const { scope } = resolved;
      const result = await readToolCalls(client, scope);
      if (result === undefined) return;
      let calls = result.calls;
      let unmatchable = 0;
      if (scope.kind === "file") {
        const paths = { relative: scope.relative, absolute: resolved.absolute };
        calls = calls.filter((c) => {
          if (c.params === null || c.params === undefined || isTruncatedSentinel(c.params)) {
            unmatchable++;
            return false;
          }
          return mentionsFile(c.params, paths, deps.caseInsensitivePaths);
        });
      }
      if (calls.length === 0) {
        info(noMatchMessage(scope, unmatchable, result.capHit, result.partial));
        return;
      }
      await deps.openMarkdown(
        toolCallsTitle(scope),
        renderToolCalls({
          calls,
          scope,
          readAt: deps.now(),
          capHit: result.capHit,
          partial: result.partial,
          unmatchable,
        }),
      );
    }),

    "nimbus.verifyAuditChain": frame("verify the audit chain", async (client) => {
      const res = await deps.window.withProgress(
        { location: PROGRESS_LOCATION_NOTIFICATION, title: "Verifying the audit chain…" },
        () => client.auditVerify({ full: true }),
      );
      if (res.ok) {
        const n = res.verifiedRows;
        info(
          `Audit chain intact — ${n.toLocaleString("en-US")} ${n === 1 ? "row" : "rows"} verified.`,
        );
        return;
      }
      const reason = res.reason !== undefined && res.reason !== "" ? `: ${res.reason}` : "";
      void deps.window.showErrorMessage(
        `Audit chain broke at row ${res.firstBreakAtId ?? "?"}${reason}.`,
      );
    }),
  };
}
