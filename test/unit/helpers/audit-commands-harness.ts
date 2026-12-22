// The audit commands over a faked client and UI.

import type { ConsentDecision, ToolCallLogEntry } from "@nimbus-dev/client";
import { vi } from "vitest";
import { createAuditCommands } from "../../../src/audit/commands.js";
import type { SessionSummary } from "../../../src/sidebar/sessions.js";

export const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
export const DAY = 86_400_000;

export function decision(id: number): ConsentDecision {
  return {
    auditId: id,
    actionType: "fs.write",
    decision: "approved",
    answerSource: "human",
    timestamp: NOW - id * 1000,
  };
}

export function call(
  id: number,
  params: unknown,
  over: Partial<ToolCallLogEntry> = {},
): ToolCallLogEntry {
  return {
    id,
    sessionId: "s1",
    toolId: `tool-${id}`,
    service: "fs",
    calledAt: NOW - id * 1000,
    durationMs: 5,
    resultEnvelope: "ok",
    status: "ok",
    params,
    ...over,
  };
}

export function session(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: "s1",
    lastWriteAt: NOW - 60_000,
    chunkCount: 2,
    title: null,
    pinned: false,
    pinnedAt: null,
    ...over,
  };
}

interface HarnessOpts {
  connected?: boolean;
  client?: Record<string, unknown>;
  pick?: (items: readonly { label: string }[], opts: unknown) => unknown;
  current?: string;
  activeFile?: { relative: string; absolute: string; basename: string };
  sessions?: SessionSummary[];
}

export function harness(over: HarnessOpts = {}) {
  const logged: string[] = [];
  let cancel: (() => void) | undefined;
  const client = {
    auditConsentHistory: vi.fn(async (..._a: unknown[]) => ({
      decisions: [decision(1)],
      hasMore: false,
      nextCursor: null,
    })),
    auditToolCalls: vi.fn(async (..._a: unknown[]) => ({
      toolCalls: [call(1, { path: "x" })],
      hasMore: false,
      nextCursor: null,
    })),
    auditVerify: vi.fn(async (..._a: unknown[]) => ({
      ok: true,
      verifiedRows: 42,
      lastVerifiedId: 42,
    })),
    ...over.client,
  };
  const window = {
    showInformationMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showErrorMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showQuickPick: vi.fn(async (items: readonly { label: string }[], opts?: unknown) =>
      over.pick ? over.pick(items, opts) : items[0],
    ),
    withProgress: vi.fn(
      async (
        _o: unknown,
        task: (p: unknown, t: { onCancellationRequested(cb: () => void): unknown }) => unknown,
      ) =>
        task(
          { report: () => {} },
          {
            onCancellationRequested: (cb: () => void) => {
              cancel = cb;
              return { dispose: () => {} };
            },
          },
        ),
    ),
  };
  const openMarkdown = vi.fn(async (_t: string, _c: string) => {});
  const noteTransportFailure = vi.fn();
  const listSessions = vi.fn(async () => over.sessions ?? [session()]);
  const commands = createAuditCommands({
    window: window as never,
    client: () => (over.connected === false ? undefined : (client as never)),
    currentSessionId: () => over.current,
    activeFile: () => over.activeFile,
    listSessions,
    openMarkdown,
    noteTransportFailure,
    log: {
      warn: (m: string) => logged.push(`warn:${m}`),
      debug: (m: string) => logged.push(`debug:${m}`),
    },
    now: () => NOW,
    caseInsensitivePaths: false,
  });
  return {
    commands,
    client,
    window,
    openMarkdown,
    noteTransportFailure,
    listSessions,
    logged,
    cancel: () => cancel?.(),
  };
}

export const byLabel =
  (...labels: string[]) =>
  (items: readonly { label: string }[]) => {
    for (const l of labels) {
      const hit = items.find((i) => i.label === l);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
