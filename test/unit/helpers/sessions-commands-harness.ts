// The session commands over a faked client, UI and store.

import { vi } from "vitest";
import { createSessionCommands } from "../../../src/sessions/commands.js";
import type { SessionSummary } from "../../../src/sidebar/sessions.js";

export const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
export const ID_A = "aaaaaaaa-1111-2222-3333-444444444444";
export const ID_B = "bbbbbbbb-1111-2222-3333-444444444444";

export function summary(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: ID_A,
    lastWriteAt: NOW - 60_000,
    chunkCount: 4,
    title: null,
    pinned: false,
    pinnedAt: null,
    ...over,
  };
}

export function row(s: SessionSummary = summary()) {
  return { label: "x", contextValue: "nimbusSession", payload: s };
}

export const SESSIONS: SessionSummary[] = [
  summary({ sessionId: ID_A, title: "Alpha" }),
  summary({ sessionId: ID_B, pinned: true, pinnedAt: NOW - 1000 }),
];

interface HarnessOpts {
  client?: Record<string, unknown> | "none";
  window?: Record<string, unknown>;
  current?: string;
  replying?: boolean;
}

export function harness(over: HarnessOpts = {}) {
  const order: string[] = [];
  const logged: string[] = [];
  const client = {
    sessionList: vi.fn(async () => ({ sessions: SESSIONS })),
    sessionSetTitle: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
    sessionSetPinned: vi.fn(async (..._a: unknown[]) => ({ ok: true })),
    sessionRecall: vi.fn(async (..._a: unknown[]) => ({
      chunks: [{ chunkText: "hello there", role: "user", createdAt: NOW - 5000, distance: 0.1 }],
    })),
    getSessionTranscript: vi.fn(async (..._a: unknown[]) => ({
      sessionId: ID_A,
      turns: [{ role: "user", text: "hi", timestamp: NOW - 10_000 }],
      hasMore: false,
    })),
    sessionClear: vi.fn(async (..._a: unknown[]) => {
      order.push("sessionClear");
      return { ok: true, cleared: ID_A };
    }),
    ...(over.client === "none" ? {} : over.client),
  };
  const window = {
    showInformationMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showWarningMessage: vi.fn(async (..._a: unknown[]) => "Clear"),
    showErrorMessage: vi.fn(async (..._a: unknown[]) => undefined),
    showInputBox: vi.fn(async (..._a: unknown[]): Promise<string | undefined> => "New name"),
    showQuickPick: vi.fn(async (items: readonly unknown[], ..._a: unknown[]) => items[0]),
    ...over.window,
  };
  const refresh = vi.fn();
  const resetConversation = vi.fn(async () => {
    order.push("reset");
  });
  const openSession = vi.fn(async (_id: string) => {});
  const openMarkdown = vi.fn(async (_name: string, _content: string) => {});
  const noteTransportFailure = vi.fn();
  const log = {
    info: (m: string) => logged.push(`info:${m}`),
    warn: (m: string) => logged.push(`warn:${m}`),
    error: (m: string) => logged.push(`error:${m}`),
    debug: (m: string) => logged.push(`debug:${m}`),
  };
  const commands = createSessionCommands({
    window: window as never,
    client: () => (over.client === "none" ? undefined : (client as never)),
    currentSessionId: () => over.current,
    isReplying: () => over.replying ?? false,
    resetConversation,
    openSession,
    openMarkdown,
    refresh,
    noteTransportFailure,
    log,
    now: () => NOW,
  });
  const run = async (id: string, node?: unknown): Promise<void> => {
    const fn = commands[id];
    if (fn === undefined) throw new Error(`no command ${id}`);
    await fn(node);
  };
  return {
    commands,
    run,
    client,
    window,
    refresh,
    resetConversation,
    openSession,
    openMarkdown,
    noteTransportFailure,
    logged,
    order,
  };
}

export const infos = (h: ReturnType<typeof harness>) =>
  h.window.showInformationMessage.mock.calls.map((c) => c[0]);
