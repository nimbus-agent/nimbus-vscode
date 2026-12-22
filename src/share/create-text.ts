import type { ShareApprovalRequest } from "@nimbus-dev/client";
import { isEmailShaped, redactAddresses } from "../email-shaped.js";
import { redactJson } from "../extensions/render.js";
import {
  clampText,
  fenceFor,
  plainLine,
  safeTitlePart,
  splitStrippedLines,
} from "../markdown-text.js";
import { trimEndWhile, trimStartWhile } from "../trim-chars.js";

// Pure: the text of *Share a Session…* and the rule that ties a consent request
// to the create this window started. The preview is third-party text the Gateway
// built: addresses are replaced before anything is cut, the redaction set is
// counted and never listed, and a title is never an address. No `vscode`.

export type ShareKindChoice = "transcript" | "recipe";

/** What the editor sent to create the share: `path` absent means keep only. */
export type SentShare = { sessionId: string; kind: ShareKindChoice; path?: string };

const DAY_MS = 86_400_000;

export const EXPIRY_CHOICES: readonly { label: string; ms?: number }[] = [
  { label: "Never" },
  { label: "1 day", ms: DAY_MS },
  { label: "7 days", ms: 7 * DAY_MS },
  { label: "30 days", ms: 30 * DAY_MS },
];

export const SHARE_TEXT = {
  busy: "A share is already waiting for your approval.",
  noLongerPending: "The Gateway no longer has that request; the share was not approved.",
  answerFailed:
    "Nimbus could not send your answer; the Gateway will decline the share when its prompt times out.",
  rejected: "Not shared.",
  neverReached: "The Gateway's consent request never reached the editor.",
  badParams: "The Gateway refused the share's settings.",
  forbidden: "This Gateway does not let the editor create shares.",
  failed:
    "Sharing failed. The Gateway may already have signed it — check Show My Shares before trying again.",
  connectionChanged: "The Gateway connection changed; the share was not approved from here.",
  oldGateway: "Sharing from the editor needs Nimbus Gateway 12.13.0 or later.",
  shared: (hash: string): string => `Shared. Content hash \`${hash.slice(0, 12)}\`.`,
} as const;

const TITLE_MAX = 80;
const FILE_NAME_MAX = 60;
const DEST_MAX = 300;
const PREVIEW_MAX = 1_500;
const FULL_MAX = 200_000;

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * True only for the consent request this window's create raised: the same
 * session, kind and file sink, and the same destination — the path sent, or
 * `null` for a share kept in Nimbus only.
 */
export function isOurRequest(
  req: ShareApprovalRequest,
  sent: SentShare,
  platform: NodeJS.Platform,
): boolean {
  if (req.sessionId !== sent.sessionId || req.kind !== sent.kind || req.sink !== "file")
    return false;
  if (sent.path === undefined) return req.destination === null;
  return req.destination !== null && samePath(req.destination, sent.path, platform);
}

/** A file name for the save dialog: the session title made safe, or `session`. */
export function saveFileName(title: string, kind: ShareKindChoice): string {
  const ext = kind === "recipe" ? ".share.yaml" : ".share.json";
  const cleaned = title.replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, "").replace(/\.{2,}/g, ".");
  const bare = trimEndWhile(trimStartWhile(cleaned, /[.\s]/), /[.\s]/);
  const base = clampText(bare, FILE_NAME_MAX).text.trim();
  const safe = base.length === 0 || isEmailShaped(title) || isEmailShaped(base) ? "session" : base;
  return `${safe}${ext}`;
}

function shownTitle(title: string): string {
  return title.trim().length === 0 || isEmailShaped(title)
    ? "a session"
    : plainLine(title, TITLE_MAX);
}

export function modalTitle(kind: ShareKindChoice, title: string): string {
  return `Share this ${kind} of "${shownTitle(title)}"?`;
}

function collectLeaves(v: unknown, lines: string[], budget: { left: number }): void {
  if (budget.left <= 0) return;
  if (typeof v === "string") {
    for (const line of splitStrippedLines(redactAddresses(v))) {
      if (budget.left <= 0) return;
      lines.push(line);
      budget.left -= line.length + 1;
    }
    return;
  }
  if (typeof v !== "object" || v === null) return;
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length && budget.left > 0; i++) collectLeaves(v[i], lines, budget);
    return;
  }
  for (const x of Object.values(v)) {
    if (budget.left <= 0) return;
    collectLeaves(x, lines, budget);
  }
}

/**
 * The preview's string leaves, depth first, one per line, addresses replaced
 * and controls stripped, cut at `max` with `…`. The walk stops at the cut, so a
 * huge preview costs no more than a small one.
 */
export function previewText(preview: unknown, max: number): string {
  const lines: string[] = [];
  const budget = { left: max + 1 };
  collectLeaves(preview, lines, budget);
  const { text, clamped } = clampText(lines.join("\n"), max);
  return clamped || budget.left <= 0 ? `${text}…` : text;
}

function redactionLine(set: readonly string[]): string {
  const n = set.length;
  if (n === 0) return "Nothing redacted";
  return `${n} ${n === 1 ? "kind" : "kinds"} of data redacted`;
}

export function modalDetail(req: ShareApprovalRequest, expiryLabel: string): string {
  const dest =
    req.destination === null
      ? "Kept in Nimbus only"
      : `Saved to ${plainLine(redactAddresses(req.destination), DEST_MAX)}`;
  return [
    dest,
    redactionLine(req.redactionSet),
    `Expires: ${expiryLabel}`,
    "",
    previewText(req.preview, PREVIEW_MAX),
  ].join("\n");
}

/** The whole preview as fenced JSON, e-mail-shaped leaves replaced, cut at 200,000 characters. */
export function fullPreviewMarkdown(preview: unknown): string {
  const json = JSON.stringify(redactJson(preview), null, 2) ?? "null";
  const { text, clamped } = clampText(json, FULL_MAX);
  const body = clamped ? `${text}\n… (cut)` : text;
  const fence = fenceFor(body);
  return `${fence}json\n${body}\n${fence}\n`;
}

export function previewTitle(title: string): string {
  if (title.trim().length === 0 || isEmailShaped(title)) return "Share preview.md";
  const safe = safeTitlePart(title);
  return safe.length === 0 ? "Share preview.md" : `Share preview — ${safe}.md`;
}
