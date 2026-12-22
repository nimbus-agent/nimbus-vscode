import { isJsonRpcError, type NimbusClient } from "@nimbus-dev/client";

import type { Logger } from "../logging.js";
import {
  type SessionSummary,
  sessionLabel,
  sessionPayloadOf,
  sortSessions,
} from "../sidebar/sessions.js";
import type { WindowApi } from "../vscode-shim.js";
import { pickSession } from "./pick.js";
import {
  describeSessionError,
  exportFileName,
  recallPicks,
  renderTranscriptMarkdown,
  type SessionAction,
  titleToSend,
  validateTitle,
} from "./text.js";

export type SessionClientLike = Pick<
  NimbusClient,
  | "sessionList"
  | "sessionSetTitle"
  | "sessionSetPinned"
  | "sessionRecall"
  | "getSessionTranscript"
  | "sessionClear"
>;

export interface SessionCommandDeps {
  window: WindowApi;
  client: () => SessionClientLike | undefined;
  currentSessionId: () => string | undefined;
  /**
   * True while the chat is streaming a reply. A first reply has no stored
   * session id until `done`, so "nothing current" can still be a session in
   * the making.
   */
  isReplying: () => boolean;
  /** Stops any reply and resets the conversation; clears the store if the panel is closed. */
  resetConversation: () => Promise<void>;
  /** Resumes the session in the chat panel AND reveals the panel. */
  openSession: (sessionId: string) => Promise<void>;
  openMarkdown: (fileName: string, content: string) => Promise<void>;
  refresh: () => void;
  noteTransportFailure: (e: unknown) => void;
  log: Logger;
  now: () => number;
}

const NOT_CONNECTED = "Nimbus: not connected to Gateway.";
const RENAME_PROMPT = "Name this session (leave empty to clear the name)";

type Filter = "all" | "unpinned" | "pinned";

// Thrown out of target resolution once the user has already been told why it
// stopped (Esc, an empty list, a mapped error), so the caller just returns.
const STOP = Symbol("stop");

function info(deps: SessionCommandDeps, text: string): void {
  void deps.window.showInformationMessage(text, {});
}

function fail(deps: SessionCommandDeps, e: unknown, action: SessionAction): void {
  const note = describeSessionError(e, action);
  if (note.level === "info") info(deps, note.text);
  else void deps.window.showWarningMessage(note.text);
  if (note.refused) deps.refresh();
  if (!isJsonRpcError(e)) {
    deps.log.warn(note.text);
    deps.noteTransportFailure(e);
  }
}

async function listSessions(
  deps: SessionCommandDeps,
  client: SessionClientLike,
  action: SessionAction,
): Promise<SessionSummary[] | typeof STOP> {
  try {
    return sortSessions((await client.sessionList()).sessions);
  } catch (e) {
    fail(deps, e, action);
    return STOP;
  }
}

async function resolveTarget(
  deps: SessionCommandDeps,
  client: SessionClientLike,
  node: unknown,
  action: SessionAction,
  filter: Filter,
): Promise<SessionSummary | typeof STOP> {
  const fromRow = sessionPayloadOf(node);
  if (fromRow !== undefined) return fromRow;
  const all = await listSessions(deps, client, action);
  if (all === STOP) return STOP;
  if (all.length === 0) {
    info(deps, "Nimbus: no sessions yet.");
    return STOP;
  }
  const offered = filter === "all" ? all : all.filter((s) => s.pinned === (filter === "pinned"));
  if (offered.length === 0) {
    info(
      deps,
      filter === "pinned" ? "Nimbus: no pinned sessions." : "Nimbus: no unpinned sessions.",
    );
    return STOP;
  }
  return (await pickSession(deps.window, offered, deps.now())) ?? STOP;
}

/** The connected client, or undefined once the user has been told there is none. */
function connected(deps: SessionCommandDeps): SessionClientLike | undefined {
  const client = deps.client();
  if (client === undefined) void deps.window.showErrorMessage(NOT_CONNECTED);
  return client;
}

/**
 * Common frame: connected check (before any prompt), target, per-session
 * guard (acquired once the target is known, before any RPC), error mapping.
 */
function perSession(
  deps: SessionCommandDeps,
  inFlight: Set<string>,
  action: SessionAction,
  filter: Filter,
  body: (
    deps: SessionCommandDeps,
    client: SessionClientLike,
    target: SessionSummary,
  ) => Promise<void>,
): (node?: unknown) => Promise<void> {
  return async (node?: unknown): Promise<void> => {
    const client = connected(deps);
    if (client === undefined) return;
    const target = await resolveTarget(deps, client, node, action, filter);
    if (target === STOP) return;
    // An empty id is the client's clear-all path; never act on one.
    if (target.sessionId === "") return;
    if (inFlight.has(target.sessionId)) return;
    inFlight.add(target.sessionId);
    try {
      await body(deps, client, target);
    } catch (e) {
      fail(deps, e, action);
    } finally {
      inFlight.delete(target.sessionId);
    }
  };
}

async function renameSession(
  deps: SessionCommandDeps,
  client: SessionClientLike,
  t: SessionSummary,
): Promise<void> {
  const value = await deps.window.showInputBox({
    prompt: RENAME_PROMPT,
    value: t.title ?? "",
    validateInput: validateTitle,
  });
  if (value === undefined || validateTitle(value) !== undefined) return;
  const title = titleToSend(value);
  if (title === (t.title ?? null)) return;
  await client.sessionSetTitle({ sessionId: t.sessionId, title });
  deps.refresh();
}

async function setPinned(
  deps: SessionCommandDeps,
  client: SessionClientLike,
  t: SessionSummary,
  pinned: boolean,
): Promise<void> {
  await client.sessionSetPinned({ sessionId: t.sessionId, pinned });
  deps.refresh();
}

async function searchInSession(
  deps: SessionCommandDeps,
  client: SessionClientLike,
  t: SessionSummary,
): Promise<void> {
  const raw = await deps.window.showInputBox({
    prompt: `Search in "${sessionLabel(t)}"`,
    validateInput: (v) => (v.trim() === "" ? "Enter something to search for." : undefined),
  });
  const query = raw?.trim() ?? "";
  if (query === "") return;
  const res = await client.sessionRecall({ sessionId: t.sessionId, query, topK: 8 });
  const picks = recallPicks(res.chunks, deps.now());
  if (picks.length === 0) {
    info(deps, "Nimbus: no matches in this session.");
    return;
  }
  const chosen = await deps.window.showQuickPick(picks, {
    placeHolder: `Matches in "${sessionLabel(t)}"`,
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (chosen === undefined) return;
  await deps.openSession(t.sessionId);
}

async function exportSession(
  deps: SessionCommandDeps,
  client: SessionClientLike,
  t: SessionSummary,
): Promise<void> {
  const transcript = await client.getSessionTranscript({ sessionId: t.sessionId, limit: 500 });
  if (transcript.turns.length === 0) {
    info(deps, "Nimbus: nothing to export — this session's transcript is empty.");
    return;
  }
  const markdown = renderTranscriptMarkdown(
    {
      title: t.title,
      sessionId: t.sessionId,
      turns: transcript.turns,
      hasMore: transcript.hasMore,
    },
    deps.now(),
  );
  await deps.openMarkdown(exportFileName(t.sessionId), markdown);
}

async function clearSession(
  deps: SessionCommandDeps,
  client: SessionClientLike,
  t: SessionSummary,
): Promise<void> {
  const pinnedNote = t.pinned ? " It is pinned." : "";
  const answer = await deps.window.showWarningMessage(
    `Clear "${sessionLabel(t)}"? Its messages are deleted from the Gateway.${pinnedNote}`,
    { modal: true },
    "Clear",
  );
  if (answer !== "Clear") return;
  // Reset first, so no in-flight reply writes back into a cleared session.
  // With no current id, a reply in flight may be this session's first one:
  // its id lands on `done`, which would make the cleared session current.
  const currentId = deps.currentSessionId();
  if (currentId === t.sessionId || (currentId === undefined && deps.isReplying())) {
    await deps.resetConversation();
  }
  await client.sessionClear({ sessionId: t.sessionId });
  deps.refresh();
}

async function clearUnpinned(deps: SessionCommandDeps, client: SessionClientLike): Promise<void> {
  const all = await listSessions(deps, client, "clearAll");
  if (all === STOP) return;
  if (all.length === 0) {
    info(deps, "Nimbus: no sessions yet.");
    return;
  }
  const pinnedCount = all.filter((s) => s.pinned).length;
  if (pinnedCount === all.length) {
    info(deps, "Nimbus: no unpinned sessions.");
    return;
  }
  const keptNote = pinnedCount > 0 ? ` ${pinnedCount} pinned session(s) will be kept.` : "";
  const answer = await deps.window.showWarningMessage(
    `Clear all unpinned sessions?${keptNote}`,
    { modal: true },
    "Clear",
  );
  if (answer !== "Clear") return;
  const currentId = deps.currentSessionId();
  const current = all.find((s) => s.sessionId === currentId);
  // An unlisted current (none stored yet, or not in the list) may be a
  // first reply still streaming, whose id would land on `done`.
  const resetNeeded = current === undefined ? deps.isReplying() : !current.pinned;
  if (resetNeeded) await deps.resetConversation();
  const res = await client.sessionClear({});
  const kept = res.keptPinned ?? 0;
  const keptSuffix = kept > 0 ? ` — kept ${kept} pinned` : "";
  info(deps, `Nimbus: sessions cleared${keptSuffix}`);
  deps.refresh();
}

export function createSessionCommands(
  deps: SessionCommandDeps,
): Record<string, (node?: unknown) => Promise<void>> {
  // One action per session at a time; clear-all has its own guard.
  const inFlight = new Set<string>();
  let clearAllInFlight = false;

  return {
    "nimbus.renameSession": perSession(deps, inFlight, "rename", "all", renameSession),
    "nimbus.pinSession": perSession(deps, inFlight, "pin", "unpinned", (d, c, t) =>
      setPinned(d, c, t, true),
    ),
    "nimbus.unpinSession": perSession(deps, inFlight, "unpin", "pinned", (d, c, t) =>
      setPinned(d, c, t, false),
    ),
    "nimbus.searchInSession": perSession(deps, inFlight, "search", "all", searchInSession),
    "nimbus.exportSession": perSession(deps, inFlight, "export", "all", exportSession),
    "nimbus.clearSession": perSession(deps, inFlight, "clear", "all", clearSession),
    "nimbus.clearAllSessions": async () => {
      const client = connected(deps);
      if (client === undefined) return;
      if (clearAllInFlight) return;
      clearAllInFlight = true;
      try {
        await clearUnpinned(deps, client);
      } catch (e) {
        fail(deps, e, "clearAll");
      } finally {
        clearAllInFlight = false;
      }
    },
  };
}
