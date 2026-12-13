import type { ToolCallLogEntry } from "@nimbus-dev/client";

import { clampText, escapeInline, fenceFor, inlineCode } from "../markdown-text.js";
import { shortId } from "../sidebar/sessions.js";
import { formatLocalTime } from "./approvals.js";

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
  const slashed = s.replace(/\\/g, "/");
  return lower ? slashed.toLowerCase() : slashed;
}

/** Whether some string leaf of `params` contains the file's relative or absolute path. */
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
      return (rel !== "" && leaf.includes(rel)) || (abs !== "" && leaf.includes(abs));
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

function scopeLine(scope: ToolCallScope): string {
  switch (scope.kind) {
    case "session":
      return `Calls recorded for session ${escapeInline(shortId(scope.sessionId))}.`;
    case "file":
      return `Calls in the last 7 days whose recorded parameters mention ${inlineCode(scope.relative)} — a text match, not a Gateway filter.`;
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
        : "Showing the newest 500 calls; the Gateway holds more.",
      "",
    );
  }
  if (input.scope.kind === "file" && input.unmatchable > 0) {
    out.push(`${input.unmatchable} calls had no recorded parameters and could not be matched.`, "");
  }
  for (const c of [...input.calls].reverse()) {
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

export function noMatchMessage(scope: ToolCallScope, unmatchable: number, capHit: boolean): string {
  switch (scope.kind) {
    case "session":
      return "Nimbus: no tool calls recorded for this session.";
    case "recent":
      return "Nimbus: no tool calls recorded.";
    case "file": {
      const q: string[] = [];
      if (unmatchable > 0) q.push(`${unmatchable} had no recorded parameters`);
      if (capHit) q.push("the scan stopped at 2,000 calls");
      return `Nimbus: no calls in the last 7 days mention this file${q.length > 0 ? ` (${q.join("; ")})` : ""}.`;
    }
  }
}
