import type { ToolCallLogEntry } from "@nimbus-dev/client";

import { clampText, escapeInline, fenceFor, inlineCode } from "../markdown-text.js";
import { shortId } from "../sidebar/sessions.js";
import { formatLocalTime, PAGING_STOPPED_EARLY } from "./approvals.js";

// The file match and Markdown rendering behind "Show Tool Calls…". Pure: the
// command does the Gateway reads.

const PARAMS_MAX = 4_000;
const ENVELOPE_MAX = 2_000;
const MAX_DEPTH = 32;

export type ToolCallScope =
  | { kind: "session"; sessionId: string }
  | { kind: "file"; relative: string; basename: string }
  | { kind: "recent" };

/** The Gateway's loss-visible marker: a plain object whose only key is `truncated: true`. */
export function isTruncatedSentinel(params: unknown): boolean {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return false;
  const keys = Object.keys(params);
  return (
    keys.length === 1 &&
    keys[0] === "truncated" &&
    (params as Record<string, unknown>).truncated === true
  );
}

function normalise(s: string, lower: boolean): string {
  const slashed = s.replaceAll("\\", "/");
  return lower ? slashed.toLowerCase() : slashed;
}

const PATH_CHAR = /[A-Za-z0-9._-]/;

/** `./` right before `at`, itself at the start or after a non-path character. */
function dotSlashAt(hay: string, at: number): boolean {
  if (at < 2 || hay.charAt(at - 2) !== ".") return false;
  return at === 2 || !PATH_CHAR.test(hay.charAt(at - 3));
}

/** A `.` ending a sentence: followed by the end of the string or a non-path character. */
function sentenceEnd(hay: string, end: number): boolean {
  if (hay.charAt(end) !== ".") return false;
  const next = hay.charAt(end + 1);
  return next === "" || !PATH_CHAR.test(next);
}

/**
 * Whether `needle` occurs in `hay` as a whole path: the character after it is
 * not a path character, nor is the one before. With `rejectSlashBefore`, a
 * preceding `/` also fails, since a relative path there is the tail of some
 * other path.
 */
function containsPath(hay: string, needle: string, rejectSlashBefore: boolean): boolean {
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    const before = at === 0 ? "" : hay.charAt(at - 1);
    const after = hay.charAt(at + needle.length);
    const startOk =
      before === "" ||
      (!PATH_CHAR.test(before) && !(rejectSlashBefore && before === "/" && !dotSlashAt(hay, at)));
    const endOk = after === "" || !PATH_CHAR.test(after) || sentenceEnd(hay, at + needle.length);
    if (startOk && endOk) return true;
  }
  return false;
}

/**
 * Whether some string leaf of `params` names the file by its relative or
 * absolute path, with a path boundary on both sides.
 */
export function mentionsFile(
  params: unknown,
  paths: { relative: string; absolute: string },
  caseInsensitive: boolean,
): boolean {
  const rel = normalise(paths.relative, caseInsensitive);
  const abs = normalise(paths.absolute, caseInsensitive);
  const walk = (value: unknown, depth: number): boolean => {
    if (depth > MAX_DEPTH) return false;
    if (typeof value === "string") {
      const leaf = normalise(value, caseInsensitive);
      return (
        (rel !== "" && containsPath(leaf, rel, true)) ||
        (abs !== "" && containsPath(leaf, abs, false))
      );
    }
    if (Array.isArray(value)) return value.some((v) => walk(v, depth + 1));
    if (typeof value === "object" && value !== null) {
      return Object.values(value).some((v) => walk(v, depth + 1));
    }
    return false;
  };
  return walk(params, 0);
}

function scopeWord(scope: ToolCallScope): string {
  switch (scope.kind) {
    case "session":
      return `session ${shortId(scope.sessionId)}`;
    case "file":
      return scope.basename;
    case "recent":
      return "recent";
  }
}

export function toolCallsTitle(scope: ToolCallScope): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping controls is the point
  const safe = scopeWord(scope).replace(/[?#/\\%\u0000-\u001f\u007f-\u009f]/g, "_");
  return `Tool calls — ${safe}.md`;
}

function fenced(text: string, lang: string): string[] {
  const fence = fenceFor(text);
  return [`${fence}${lang}`, text, fence];
}

function clampNote(original: number, max: number): string {
  return `*Output clamped: showing the first ${max.toLocaleString("en-US")} of ${original.toLocaleString("en-US")} characters.*`;
}

/** A path for one line: whitespace runs collapsed, controls stripped. */
function onePathLine(path: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping controls is the point
  return path.replace(/\s+/g, " ").replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

function scopeLine(scope: ToolCallScope): string {
  switch (scope.kind) {
    case "session":
      return `Calls recorded for session ${escapeInline(shortId(scope.sessionId))}.`;
    case "file":
      return `Calls in the last 7 days whose recorded parameters mention ${inlineCode(onePathLine(scope.relative))} — a text match, not a Gateway filter.`;
    case "recent":
      return "The most recent calls the Gateway recorded.";
  }
}

function paramsBlock(params: unknown): string[] {
  if (isTruncatedSentinel(params))
    return ["the Gateway kept no parameters for this call (too large)"];
  if (params === null || params === undefined) return ["no parameters recorded"];
  const pretty = JSON.stringify(params, null, 2) ?? "null";
  const clamped = clampText(pretty, PARAMS_MAX);
  const out = fenced(clamped.text, "json");
  if (clamped.clamped) out.push(clampNote(pretty.length, PARAMS_MAX));
  return out;
}

export function renderToolCalls(input: {
  calls: readonly ToolCallLogEntry[];
  scope: ToolCallScope;
  readAt: number;
  capHit: boolean;
  /** The Gateway's paging stopped while it still reported more. */
  partial: boolean;
  unmatchable: number;
  timeZoneOffsetMin?: number;
}): string {
  const tz = input.timeZoneOffsetMin;
  const out: string[] = [
    "# Tool calls",
    "",
    `${scopeLine(input.scope)} Read ${formatLocalTime(input.readAt, tz)}.`,
    "",
    "Parameters are shown as the Gateway recorded them, after its own redaction.",
    "",
  ];
  if (input.capHit) {
    out.push(
      input.scope.kind === "file"
        ? "The scan stopped at 2,000 calls; older calls in the window were not checked."
        : "Showing the first 500 calls the Gateway returned; it holds more.",
      "",
    );
  }
  if (input.partial) out.push(`${PAGING_STOPPED_EARLY}; older calls were not checked.`, "");
  if (input.scope.kind === "file" && input.unmatchable > 0) {
    out.push(`${input.unmatchable} calls had no recorded parameters and could not be matched.`, "");
  }
  // The client does not document the page order, so sort here: newest first,
  // the higher id first on a tie.
  const newestFirst = [...input.calls].sort((a, b) => b.calledAt - a.calledAt || b.id - a.id);
  for (const c of newestFirst) {
    out.push(
      `### ${escapeInline(c.toolId)} · ${escapeInline(c.status)} · ${formatLocalTime(c.calledAt, tz)}`,
      "",
      `${escapeInline(c.service)} · ${c.durationMs} ms · session ${c.sessionId === null || c.sessionId === "" ? "none" : escapeInline(shortId(c.sessionId))}`,
      "",
      ...paramsBlock(c.params),
      "",
    );
    const env = clampText(c.resultEnvelope, ENVELOPE_MAX);
    out.push("Result:", "", ...fenced(env.text, ""));
    if (env.clamped) out.push(clampNote(c.resultEnvelope.length, ENVELOPE_MAX));
    out.push("");
  }
  return `${out.join("\n")}\n`;
}

export function noMatchMessage(
  scope: ToolCallScope,
  unmatchable: number,
  capHit: boolean,
  partial: boolean,
): string {
  const q: string[] = [];
  if (scope.kind === "file" && unmatchable > 0) q.push(`${unmatchable} had no recorded parameters`);
  if (scope.kind === "file" && capHit) q.push("the scan stopped at 2,000 calls");
  if (partial) q.push("the Gateway's paging stopped early");
  const qualifier = q.length > 0 ? ` (${q.join("; ")})` : "";
  switch (scope.kind) {
    case "session":
      return `Nimbus: no tool calls recorded for this session${qualifier}.`;
    case "recent":
      return `Nimbus: no tool calls recorded${qualifier}.`;
    case "file":
      return `Nimbus: no calls in the last 7 days mention this file${qualifier}.`;
  }
}
