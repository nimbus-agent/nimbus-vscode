import type { ShareInboxRow, ShareRecord, ShareVerifyResult } from "@nimbus-dev/client";
import { isEmailShaped, redactAddresses } from "../email-shaped.js";
import { redactJson } from "../extensions/render.js";
import {
  escapeInline,
  fenceFor,
  inlineCode,
  plainLine,
  safeTitlePart,
  stripLineControls,
} from "../markdown-text.js";
import { formatTabTime } from "../sidebar/relative-time.js";

// Pure: a share this Gateway made, a share a peer sent, and a verification, as
// read-only tabs. The body is the user's own (or a peer's) conversation: each
// turn fenced with addresses replaced, each block cut, and the whole tab
// stopped between blocks so a fence is never left open. The redaction set is
// counted, never listed: it is what was hidden. No `vscode`.

export const TAB_MAX = 200_000;
const BLOCK_MAX = 4_000;
const TEXT_MAX = 200;
const ERRORS_MAX = 20;
const KEY_PREFIX = 16;
const CHAIN_MAX = 10;

function text(s: string): string {
  return s.trim().length === 0 || isEmailShaped(s)
    ? "(not shown)"
    : escapeInline(plainLine(s, TEXT_MAX));
}

function code(s: string): string {
  return s.trim().length === 0 || isEmailShaped(s)
    ? "(not shown)"
    : inlineCode(plainLine(s, TEXT_MAX));
}

function fenced(body: string, lang = ""): string[] {
  const cut = stripLineControls(body, BLOCK_MAX);
  const fence = fenceFor(cut);
  return [`${fence}${lang}`, cut, fence];
}

function jsonFenced(v: unknown): string[] {
  return fenced(JSON.stringify(redactJson(v), null, 2) ?? "null", "json");
}

function titled(prefix: string, part: string, fallback: string): string {
  if (part.trim().length === 0 || isEmailShaped(part)) return fallback;
  const safe = safeTitlePart(part);
  return safe.length === 0 ? fallback : `${prefix} — ${safe}.md`;
}

export function shareTitle(r: ShareRecord): string {
  const when = new Date(r.createdAt);
  const day = Number.isNaN(when.getTime()) ? "" : when.toISOString().slice(0, 10);
  return titled("Share", `${String(r.kind)} ${day}`.trim(), "Share.md");
}

export function receivedTitle(row: ShareInboxRow): string {
  return titled("Received share", row.originLabel, "Received share.md");
}

export function verifyTitle(fileName: string): string {
  return titled("Share verification", fileName, "Share verification.md");
}

function redactionCount(set: unknown): string {
  const n = Array.isArray(set) ? set.length : 0;
  return `${n} ${n === 1 ? "string" : "strings"} redacted on top of the Gateway's own redaction`;
}

type Block = string[];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** One turn's block; none for a malformed entry. */
function turnBlocks(t: unknown, now: number): Block[] {
  if (!isRecord(t) || typeof t.text !== "string") return [];
  const role = typeof t.role === "string" ? text(t.role) : "turn";
  const when = typeof t.timestamp === "number" ? ` · ${formatTabTime(now, t.timestamp)}` : "";
  return [[`**${role}**${when}`, "", ...fenced(redactAddresses(t.text)), ""]];
}

/** One tool call's block; none for a malformed entry. */
function toolCallBlocks(c: unknown): Block[] {
  if (!isRecord(c) || typeof c.toolId !== "string") return [];
  const service = typeof c.service === "string" ? text(c.service) : "unknown service";
  const status = typeof c.status === "string" ? text(c.status) : "unknown";
  return [
    [
      `**Tool call** ${text(c.toolId)} · ${service} · ${status}`,
      "",
      ...jsonFenced(c.params ?? null),
      "",
    ],
  ];
}

/** The body's blocks: each turn, each tool call, the recipe. Malformed entries are skipped. */
function bodyBlocks(body: unknown, now: number): Block[] {
  if (!isRecord(body)) return [];
  const turns = Array.isArray(body.turns) ? body.turns.flatMap((t) => turnBlocks(t, now)) : [];
  const toolCalls = Array.isArray(body.toolCalls) ? body.toolCalls.flatMap(toolCallBlocks) : [];
  const recipe =
    body.recipe === undefined ? [] : [["**Recipe**", "", ...jsonFenced(body.recipe), ""]];
  return [...turns, ...toolCalls, ...recipe];
}

/** Appends whole blocks until the tab would pass TAB_MAX. */
function appendBlocks(out: string[], blocks: Block[]): void {
  let used = out.join("\n").length;
  let i = 0;
  for (; i < blocks.length; i++) {
    const block = blocks[i] ?? [];
    const size = block.join("\n").length + 1;
    if (used + size > TAB_MAX) break;
    out.push(...block);
    used += size;
  }
  if (i < blocks.length) out.push(`${blocks.length - i} more not shown.`);
}

function parseBody(json: string): unknown {
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

export function renderShare(r: ShareRecord, now: number): string {
  const out = [
    `- **Content hash:** ${code(r.contentHash)}`,
    `- **Session:** ${r.sessionId === null ? "no session" : code(r.sessionId)}`,
    `- **Kind:** ${text(String(r.kind))}`,
    `- **Sent to:** ${text(String(r.sink))}`,
    `- **Created:** ${formatTabTime(now, r.createdAt)}`,
    `- **Expires:** ${r.expiresAt === null ? "never" : formatTabTime(now, r.expiresAt)}`,
    `- **Redaction:** ${redactionCount(r.redactionSet)}`,
    "",
    "## What was signed",
    "",
  ];
  const body = parseBody(r.bodyJson);
  if (!isRecord(body)) {
    out.push("The signed body could not be read.");
    return `${out.join("\n")}\n`;
  }
  appendBlocks(out, bodyBlocks(body, now));
  return `${out.join("\n")}\n`;
}

export function renderReceived(row: ShareInboxRow, now: number): string {
  const body: unknown = row.share.body;
  const origin = isRecord(body) && isRecord(body.origin) ? body.origin : undefined;
  const claimedKey = typeof origin?.pubkey === "string" ? origin.pubkey : "";
  const out = [
    "> **Received from a peer and not verified:** its origin is what the share claims.",
    "",
    `- **From:** ${text(row.originLabel)}`,
    `- **Origin's claimed key prefix:** ${claimedKey === "" ? "(none)" : code(claimedKey.slice(0, KEY_PREFIX))}`,
  ];
  if (claimedKey !== "" && row.share.sig.pubkey !== claimedKey) {
    out.push("- **The signing key does not match the origin's claimed key.**");
  }
  out.push(
    `- **Hops:** ${row.hops}`,
    `- **Received:** ${formatTabTime(now, row.receivedAt)}`,
    `- **Content hash:** ${code(row.contentHash)}`,
    `- **Redaction:** ${redactionCount(isRecord(body) ? body.redactionSet : undefined)}`,
  );
  const chain = row.share.forwarding.chain;
  if (chain.length > 0) {
    const shown = chain.slice(0, CHAIN_MAX).map((h) => text(h.gatewayLabel));
    const more = chain.length > CHAIN_MAX ? `, and ${chain.length - CHAIN_MAX} more` : "";
    out.push(`- **Forwarded by:** ${shown.join(" → ")}${more}`);
  }
  out.push(
    "",
    "Replaying its tool calls stays at the terminal, after you save the share to a file: `nimbus verify-share <file> --replay`.",
    "",
    "## What was shared",
    "",
  );
  appendBlocks(out, bodyBlocks(body, now));
  return `${out.join("\n")}\n`;
}

function yes(ok: boolean, good: string, bad: string): string {
  return ok ? good : bad;
}

export function renderVerify(v: ShareVerifyResult, fileName: string, dirty: boolean): string {
  const out = [
    v.ok ? "**Valid**" : "**Not valid**",
    "",
    `- **File:** ${code(fileName)}`,
    `- **Signature:** ${yes(v.signatureValid, "valid", "not valid")}`,
    `- **Content hash:** ${yes(v.contentHashValid, "matches", "does not match")}`,
    `- **Expiry:** ${yes(!v.expired, "not expired", "expired")}`,
  ];
  if (v.origin !== undefined) {
    const label = text(v.origin.label);
    const origin = v.signatureValid ? label : `${label} (claimed — the signature is not valid)`;
    out.push(`- **Origin:** ${origin}`);
  }
  if (v.forwarding !== undefined) {
    out.push(
      `- **Forwarding (advisory):** ${v.forwarding.hops} hops, ${v.forwarding.hopsValid} valid, chain ${yes(v.forwarding.chainValid, "valid", "not valid")}`,
    );
  }
  if (v.errors.length > 0) {
    out.push("", "## Errors", "");
    for (const e of v.errors.slice(0, ERRORS_MAX))
      out.push(`- ${escapeInline(plainLine(redactAddresses(e), TEXT_MAX))}`);
    if (v.errors.length > ERRORS_MAX) out.push(`- ${v.errors.length - ERRORS_MAX} more not shown.`);
  }
  if (dirty) out.push("", "The file has unsaved changes: the saved file is what was verified.");
  return `${out.join("\n")}\n`;
}
