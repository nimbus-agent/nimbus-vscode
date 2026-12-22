import { IpcResponseError, isJsonRpcError } from "@nimbus-dev/client";
import type { FanOutResult } from "../egress/gated-client.js";
import { escapeInline, fenceFor, safeTitlePart, stripLineControls } from "../markdown-text.js";
import { extractReply } from "../quick-ask.js";
import { trimEndWhile } from "../trim-chars.js";
import { AGENT_CHOICE_CAVEAT, type AgentChoice } from "./picks.js";

// Pure: the comparison tab. Each reply is model output, shown fenced so it
// cannot add headings or links of its own; a failure is a fixed sentence by
// kind, never the Gateway's message (it may echo the prompt). No `vscode`.

const REPLY_MAX = 20_000;
const QUESTION_MAX = 4_000;

export function compareTitle(question: string): string {
  const part = trimEndWhile(safeTitlePart(question), /[?.!\s]/);
  return part === "" ? "Compare agents.md" : `Compare — ${part}.md`;
}

export function replyText(r: FanOutResult): string | undefined {
  return r.ok ? extractReply(r.value) : undefined;
}

function failure(error: unknown): string {
  if (error instanceof Error && error.message.startsWith("IPC request timed out")) {
    return "Failed: timed out — the agent did not answer within 2 minutes.";
  }
  if (isJsonRpcError(error)) return "Failed: the Gateway refused the request.";
  if (error instanceof IpcResponseError) return "Failed: the Gateway's answer could not be read.";
  return "Failed: the request did not reach the Gateway.";
}

function fenced(text: string): string {
  const body = stripLineControls(text, REPLY_MAX);
  const fence = fenceFor(body);
  return `${fence}\n${body}\n${fence}`;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function renderCompare(
  question: string,
  choices: readonly AgentChoice[],
  results: readonly FanOutResult[],
): string {
  const out = [
    "# Compare agents",
    "",
    "The question:",
    "",
    fenced(question.slice(0, QUESTION_MAX)),
    "",
    `*${AGENT_CHOICE_CAVEAT}*`,
    "",
  ];
  results.forEach((r, i) => {
    const choice = choices[i];
    out.push(`## ${escapeInline(choice?.name ?? r.agent ?? "Default agent")}`, "");
    if (!r.ok) {
      out.push(failure(r.error));
    } else {
      const reply = replyText(r);
      out.push(reply === undefined ? "No reply." : fenced(reply));
    }
    out.push("", `*${seconds(r.ms)}*`, "");
  });
  return out.join("\n");
}
