// Quick Ask replies as a diff: reading a reply's code, the lines a diff
// replaces, and what to do with a reply. Pure — no `vscode`, no I/O; the
// nimbus.quickAsk handler in extension.ts executes what this decides.

import { sameFile } from "./briefs/params.js";
import { lineStartOffsets } from "./diagnostics/context.js";
import { clampContext, redactPath } from "./quick-ask.js";
import { isWholeFileRewrite, spliceSelection } from "./scm/generate.js";
import type { TextDocumentLike } from "./vscode-shim.js";

/** What a diff replaces: whole lines of a file on disk, as captured at send. */
export interface QuickAskTarget {
  readonly path: string;
  readonly fullText: string;
  readonly start: number;
  /** Before the last line's terminator — never inside [start, end). */
  readonly end: number;
  readonly eol: "\n" | "\r\n";
  readonly scope: "selection" | "file";
  /** One-based, inclusive. For scope "file", 1 and the last line. */
  readonly firstLine: number;
  readonly lastLine: number;
}

/** Why a capture has no target: no diff is offered or attempted. */
export type NoTarget = "not-file" | "blank" | "truncated";

interface CaptureBase {
  /** What is sent as context, already clamped. */
  readonly code: string;
  readonly truncated: boolean;
  readonly scope: "selection" | "file";
  /** The egress preview's file note: "lines N–M", "line N" or "whole file". */
  readonly note: string;
}

export type QuickAskCapture =
  | (CaptureBase & { readonly target: QuickAskTarget })
  | (CaptureBase & { readonly target: undefined; readonly noTarget: NoTarget });

export interface SelectionPoint {
  readonly line: number;
  readonly character: number;
}

export const SHOW_AS_DIFF = "Show as diff";

/**
 * The reply's first fenced code block and the prose around it.
 *
 * Line-anchored, unlike `extractCode` (which falls back to the whole reply when
 * there is no fence — exactly the case that must not become a diff): the opener
 * is a line starting with three or more backticks, and only a line of at least
 * as many backticks closes it, so a shorter fence inside the code does not.
 * Line endings are normalised to LF, and trailing newlines are dropped from the
 * code — the target a diff replaces excludes the line terminator, so a trailing
 * newline here would add a blank line to the diff. undefined when there is no
 * block or it never closes.
 */
export function splitFirstFence(reply: string): { code: string; prose: string } | undefined {
  const lines = reply.replaceAll(/\r\n?/g, "\n").split("\n");
  const open = lines.findIndex((l) => /^\s*`{3,}/.test(l));
  if (open === -1) return undefined;
  const run = /`{3,}/.exec(lines[open] ?? "")?.[0].length ?? 3;
  for (let i = open + 1; i < lines.length; i++) {
    const t = (lines[i] ?? "").trim();
    if (t.length >= run && /^`+$/.test(t)) {
      let last = i;
      while (last > open + 1 && (lines[last - 1] ?? "") === "") last--;
      return {
        code: lines.slice(open + 1, last).join("\n"),
        prose: [...lines.slice(0, open), ...lines.slice(i + 1)].join("\n").trim(),
      };
    }
  }
  return undefined;
}

/**
 * The context Quick Ask sends, and the target a diff would replace, read from
 * one snapshot of the document.
 *
 * A selection is widened to whole lines — from the start of its first line to
 * the end of its last line's content, terminator excluded — and that is what is
 * sent, for every preset, so a diff and the prompt always cover the same lines.
 * A selection ending at character 0 of a later line does not count that line.
 * An empty or whitespace-only selection means the whole file, whose target
 * excludes one trailing terminator so a splice keeps the final newline.
 *
 * No target when the document is not a file on disk, when there is no code, or
 * when the code was clamped: a clamped selection's reply would be spliced over
 * an un-sent tail.
 */
function createLineIndex(fullText: string) {
  const starts = lineStartOffsets(fullText);
  const lastIndex = starts.length - 1;
  const clampLine = (line: number): number => Math.min(Math.max(line, 0), lastIndex);
  const lineStart = (line: number): number => starts[clampLine(line)] ?? 0;
  const contentEnd = (line: number): number => {
    const l = clampLine(line);
    const next = starts[l + 1];
    if (next === undefined) return fullText.length;
    return fullText[next - 2] === "\r" ? next - 2 : next - 1;
  };
  const offsetOf = (p: SelectionPoint): number => {
    const begin = lineStart(p.line);
    return begin + Math.min(Math.max(p.character, 0), contentEnd(p.line) - begin);
  };
  const lineOf = (offset: number): number => {
    let line = 0;
    while (line < lastIndex && (starts[line + 1] ?? Number.POSITIVE_INFINITY) <= offset) line++;
    return line;
  };
  return { clampLine, lineStart, contentEnd, offsetOf, lineOf };
}

function wholeFileEnd(fullText: string): number {
  if (fullText.endsWith("\r\n")) return fullText.length - 2;
  if (fullText.endsWith("\n")) return fullText.length - 1;
  return fullText.length;
}

function formatCaptureNote(wholeFile: boolean, firstLine: number, lastLine: number): string {
  if (wholeFile) return "whole file";
  return firstLine === lastLine ? `line ${firstLine}` : `lines ${firstLine}–${lastLine}`;
}

function detectNoTarget(scheme: string, source: string, truncated: boolean): NoTarget | undefined {
  if (scheme !== "file") return "not-file";
  if (source.trim().length === 0) return "blank";
  if (truncated) return "truncated";
  return undefined;
}

export function captureQuickAsk(input: {
  fullText: string;
  scheme: string;
  path: string;
  selection: {
    isEmpty: boolean;
    start: SelectionPoint;
    end: SelectionPoint;
  };
  max: number;
}): QuickAskCapture {
  const { fullText, selection } = input;
  const idx = createLineIndex(fullText);

  const raw = fullText.slice(idx.offsetOf(selection.start), idx.offsetOf(selection.end));
  const wholeFile = selection.isEmpty || raw.trim().length === 0;

  let start: number;
  let end: number;
  let firstLine: number;
  let source: string;
  if (wholeFile) {
    start = 0;
    end = wholeFileEnd(fullText);
    firstLine = 1;
    source = fullText;
  } else {
    const first = idx.clampLine(selection.start.line);
    const endsAtLineStart =
      selection.end.character === 0 && selection.end.line > selection.start.line;
    const last = idx.clampLine(endsAtLineStart ? selection.end.line - 1 : selection.end.line);
    start = idx.lineStart(first);
    end = idx.contentEnd(last);
    firstLine = first + 1;
    source = fullText.slice(start, end);
  }

  // End on the last content line: the reply's trailing blank lines are
  // dropped (splitFirstFence), so a target ending on a blank line would show
  // that line removed in every diff, and an unchanged echo would never read as
  // unchanged. A whole file keeps those lines outside the target too.
  while (end > start && fullText[end - 1] === "\n") {
    end -= fullText[end - 2] === "\r" ? 2 : 1;
  }
  const lastLine = Math.max(firstLine, idx.lineOf(end) + 1);
  if (!wholeFile) source = fullText.slice(start, end);

  const { code, truncated } = clampContext(source, input.max);
  const scope = wholeFile ? "file" : "selection";
  const note = formatCaptureNote(wholeFile, firstLine, lastLine);
  const base: CaptureBase = { code, truncated, scope, note };

  const noTarget = detectNoTarget(input.scheme, source, truncated);
  if (noTarget !== undefined) return { ...base, target: undefined, noTarget };
  const eol = fullText.includes("\r\n") ? "\r\n" : "\n";
  return {
    ...base,
    target: { path: input.path, fullText, start, end, eol, scope, firstLine, lastLine },
  };
}

function lines(t: QuickAskTarget): string {
  return t.firstLine === t.lastLine ? `line ${t.firstLine}` : `lines ${t.firstLine}–${t.lastLine}`;
}

/**
 * Appended to an edit preset's question. Prose is allowed after the block —
 * unlike Suggest a fix, Quick Ask has a tab for it.
 */
export function editInstruction(t: QuickAskTarget): string {
  return t.scope === "file"
    ? "Reply with the complete updated file as a single fenced code block. Put any explanation after the block."
    : `Reply with the replacement for the whole of ${lines(t)}, as a single fenced code block, indented as it should appear in the file. Put any explanation after the block.`;
}

/** The egress preview's line for an edit preset. Never a path. */
export function editOmission(t: QuickAskTarget): string {
  return `The reply is requested as a code edit of ${t.scope === "file" ? "the whole file" : lines(t)}.`;
}

export function noTargetNote(reason: NoTarget): string {
  switch (reason) {
    case "not-file":
      return "Nimbus: this document is not a file on disk, so the reply opened as text, not a diff.";
    case "blank":
      return "Nimbus: there was no code to edit, so the reply opened as text, not a diff.";
    case "truncated":
      return "Nimbus: the code was too large to send whole, so the reply opened as text, not a diff.";
  }
}

/** The Show as diff offer, which states its assumption in the message itself. */
export function showAsDiffPrompt(t: QuickAskTarget): string {
  return `Nimbus: this reply has code. Show it as a diff, assuming its first code block replaces the whole ${t.scope === "file" ? "file" : "selection"}?`;
}

/** The current text of the file document at `path`; undefined when none is open. */
export function liveTextOf(docs: readonly TextDocumentLike[], path: string): string | undefined {
  return docs.find((d) => d.uri.scheme === "file" && sameFile(d.uri.fsPath, path))?.getText();
}

export type EditPlan =
  | { kind: "text"; note: string }
  | { kind: "diff"; left: string; right: string; prose: string };

/**
 * What to do with a reply that may become a diff. Refuses — text, with a note
 * saying why — when there is no code block, when the file is no longer what
 * was captured (an edit in flight would make both sides of the diff wrong), or
 * when the code changes nothing. A whole-file reply to a selection is diffed
 * unspliced, the same rule as Suggest a fix.
 */
export function planEditReply(input: {
  reply: string;
  target: QuickAskTarget;
  live: string | undefined;
}): EditPlan {
  const { target } = input;
  const split = splitFirstFence(input.reply);
  if (split === undefined) {
    return { kind: "text", note: "Nimbus: the reply had no code block, so there is no diff." };
  }
  const { fullText, start, end, eol } = target;
  if (input.live !== fullText) {
    return {
      kind: "text",
      note: `Nimbus: ${redactPath(target.path)} changed while Nimbus was answering, so the diff would be misleading. Ask again.`,
    };
  }
  const code = eol === "\r\n" ? split.code.replaceAll("\n", "\r\n") : split.code;
  const rewrite = target.scope === "selection" && isWholeFileRewrite(code, fullText, start, end);
  let right: string;
  if (rewrite) {
    right = fullText.endsWith(eol) && !code.endsWith(eol) ? code + eol : code;
  } else {
    right = spliceSelection(fullText, start, end, code);
  }
  if (right === fullText) {
    return { kind: "text", note: "Nimbus: the reply's code matches the file — nothing to change." };
  }
  return { kind: "diff", left: fullText, right, prose: split.prose };
}
