import { isJsonRpcError } from "@nimbus-dev/client";

import { errMsg } from "../logging.js";
import { formatRelativeTime } from "../sidebar/relative-time.js";
import { shortId } from "../sidebar/sessions.js";

export type SessionAction = "rename" | "pin" | "unpin" | "search" | "export" | "clear" | "clearAll";

export interface SessionErrorNote {
  level: "info" | "warning";
  text: string;
  /** True when the Gateway answered and refused (the view should refresh). */
  refused: boolean;
}

const METHOD_NOT_FOUND = -32601;
const SEARCH_WARMING = -32021;

// Clear-all acts on every unpinned session, so its copy speaks of "sessions";
// the verb in "this Gateway can't <verb> sessions" is the same either way.
function verbOf(action: SessionAction): string {
  return action === "clearAll" ? "clear" : action;
}

export function describeSessionError(err: unknown, action: SessionAction): SessionErrorNote {
  const verb = verbOf(action);
  const all = action === "clearAll";
  if (isJsonRpcError(err)) {
    if (err.code === METHOD_NOT_FOUND) {
      return {
        level: "info",
        text: `Nimbus: this Gateway can't ${verb} sessions — update Nimbus.`,
        refused: false,
      };
    }
    if (err.code === SEARCH_WARMING) {
      return {
        level: "info",
        text: "Nimbus: the Gateway's search is still warming up — try again in a moment.",
        refused: false,
      };
    }
    return {
      level: "info",
      text: all
        ? `Nimbus: the Gateway refused to clear sessions: ${err.message}`
        : `Nimbus: the Gateway refused to ${verb} this session: ${err.message}`,
      refused: true,
    };
  }
  return {
    level: "warning",
    text: all
      ? `Nimbus: couldn't clear the sessions: ${errMsg(err)}`
      : `Nimbus: couldn't ${verb} the session: ${errMsg(err)}`,
    refused: false,
  };
}

function isControl(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (isControl(s.charCodeAt(i))) return true;
  return false;
}

/** `undefined` means valid; otherwise the message for the input box. */
export function validateTitle(input: string): string | undefined {
  const t = input.trim();
  if (t.length > 200) return "200 characters at most";
  if (hasControl(t)) return "No control characters";
  return undefined;
}

export function titleToSend(input: string): string | null {
  const t = input.trim();
  return t === "" ? null : t;
}

export function cleanForPick(text: string, max: number): string {
  let out = "";
  for (const ch of text.replace(/\s+/g, " ")) {
    if (!isControl(ch.charCodeAt(0))) out += ch;
  }
  out = out.trim().replaceAll("$(", "$\u200b(");
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

export interface RecallChunkLike {
  chunkText: string;
  role: "user" | "assistant" | "tool";
  createdAt: number;
}

export interface RecallPick {
  label: string;
  description: string;
  detail?: string;
}

export function recallPicks(chunks: readonly RecallChunkLike[], now: number): RecallPick[] {
  const picks: RecallPick[] = [];
  for (const c of chunks) {
    if (c.role === "tool") continue;
    const lines = c.chunkText.split(/\r?\n/);
    const at = lines.findIndex((l) => cleanForPick(l, 120) !== "");
    if (at < 0) continue;
    const first = cleanForPick(lines[at] ?? "", 120);
    const detail = cleanForPick(lines.slice(at + 1).join("\n"), 200);
    const icon = c.role === "user" ? "$(account)" : "$(hubot)";
    const pick: RecallPick = {
      label: `${icon} ${first}`,
      description: formatRelativeTime(now, c.createdAt),
    };
    if (detail !== "") pick.detail = detail;
    picks.push(pick);
  }
  return picks;
}

export interface TranscriptForExport {
  title: string | null;
  sessionId: string;
  turns: readonly { role: "user" | "assistant"; text: string; timestamp: number }[];
  hasMore: boolean;
}

function fenceFor(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return "`".repeat(Math.max(3, longest + 1));
}

// The title is the one piece of user text outside a fence, so every inline
// Markdown special is backslash-escaped (an `<img>` or `[x](…)` in it must
// not render), and so is a leading list or ordered-list marker.
function escapeMarkdownTitle(title: string): string {
  return title
    .replace(/[\\`*_[\]<>!#]/g, "\\$&")
    .replace(/^[-+]/, "\\$&")
    .replace(/^(\d*)\./, "$1\\.");
}

export function renderTranscriptMarkdown(t: TranscriptForExport, exportedAt: number): string {
  const title = escapeMarkdownTitle((t.title ?? "").replace(/\s+/g, " ").trim());
  const n = t.turns.length;
  const turns = `${n} ${n === 1 ? "turn" : "turns"}`;
  const out: string[] = [
    `# ${title === "" ? `Session ${shortId(t.sessionId)}` : title}`,
    "",
    `Exported ${new Date(exportedAt).toISOString()} · ${turns}`,
    "",
  ];
  if (t.hasMore) out.push(`> Incomplete: ${turns} shown; the Gateway holds more.`, "");
  for (const turn of t.turns) {
    const who = turn.role === "user" ? "You" : "Nimbus";
    const fence = fenceFor(turn.text);
    out.push(
      `## ${who} — ${new Date(turn.timestamp).toISOString()}`,
      "",
      fence,
      turn.text,
      fence,
      "",
    );
  }
  return out.join("\n");
}

export function exportFileName(sessionId: string): string {
  return `session-${shortId(sessionId).replace(/[^A-Za-z0-9._-]/g, "-")}.md`;
}
