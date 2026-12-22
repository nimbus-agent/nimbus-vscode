import { IpcResponseError, isJsonRpcError } from "@nimbus-dev/client";
import type { FanOutResult } from "../egress/gated-client.js";
import {
  escapeInline,
  fenceFor,
  inlineCode,
  safeTitlePart,
  stripLineControls,
} from "../markdown-text.js";
import { extractReply } from "../quick-ask.js";
import { asRecord } from "../sidebar/parse-helpers.js";
import { trimEndWhile } from "../trim-chars.js";
import { AGENT_ID, type AgentChoice } from "./picks.js";

// Pure: the comparison tab. Each reply is model output, shown fenced so it
// cannot add headings or links of its own; a failure is a fixed sentence by
// kind, never the Gateway's message (it may echo the prompt). No `vscode`.

const REPLY_MAX = 20_000;
const QUESTION_MAX = 4_000;
/** The default agent of every Gateway that reports who answered (12.12.0 on). */
const REPORTING_GATEWAY_DEFAULT = "nimbus";

export function compareTitle(question: string): string {
  const part = trimEndWhile(safeTitlePart(question), /[?.!\s]/);
  return part === "" ? "Compare agents.md" : `Compare — ${part}.md`;
}

export function replyText(r: FanOutResult): string | undefined {
  return r.ok ? extractReply(r.value) : undefined;
}

type AgentReport = { answeredBy: string; known: boolean };

/** Who the Gateway says answered; undefined from an older Gateway or a malformed report. */
function agentReport(value: unknown): AgentReport | undefined {
  const report = asRecord(asRecord(value)?.["agentChoice"]);
  const answeredBy = report?.["answeredBy"];
  const known = report?.["known"];
  if (typeof answeredBy !== "string" || !AGENT_ID.test(answeredBy)) return undefined;
  return typeof known === "boolean" ? { answeredBy, known } : undefined;
}

/** A choice with the non-blank reply it got, and who the Gateway says gave it. */
type Answer = { choice: AgentChoice; report: AgentReport | undefined };

function answerOf(choice: AgentChoice | undefined, r: FanOutResult): Answer | undefined {
  if (choice === undefined || !r.ok || replyText(r) === undefined) return undefined;
  return { choice, report: choice.agent === undefined ? undefined : agentReport(r.value) };
}

/** The line under an answer's heading; none for the default, which named no agent. */
function answeredByLine({ choice, report }: Answer): string | undefined {
  if (choice.agent === undefined) return undefined;
  if (report === undefined) {
    return "*The Gateway did not say which agent answered. Before 12.12.0 it ignored the choice, so this may be its default agent.*";
  }
  const by = inlineCode(report.answeredBy);
  if (report.known) return `*Answered by the ${by} agent.*`;
  return `*The Gateway has no agent named ${inlineCode(choice.agent)}, so its default agent (${by}) answered.*`;
}

/** One sentence per agent that gave two or more of the answers. */
function sameAgentNotes(answers: readonly Answer[]): string[] {
  const reports = answers.flatMap((a) => a.report ?? []);
  // No report at all: an older Gateway, whose default agent is not known here.
  if (reports.length === 0) return [];
  const defaultAgent = reports.find((r) => !r.known)?.answeredBy ?? REPORTING_GATEWAY_DEFAULT;
  const groups = new Map<string, string[]>();
  for (const { choice, report } of answers) {
    const by = choice.agent === undefined ? defaultAgent : report?.answeredBy;
    if (by === undefined) continue;
    groups.set(by, [...(groups.get(by) ?? []), escapeInline(choice.display)]);
  }
  return [...groups].flatMap(([by, names]) => {
    if (names.length < 2) return [];
    const list = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return [
      `*${list} were answered by the same agent (${inlineCode(by)}), so they may differ only by chance.*`,
      "",
    ];
  });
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
  const answers = results.map((r, i) => answerOf(choices[i], r));
  const out = [
    "# Compare agents",
    "",
    "The question:",
    "",
    fenced(question.slice(0, QUESTION_MAX)),
    "",
    ...sameAgentNotes(answers.flatMap((a) => a ?? [])),
  ];
  results.forEach((r, i) => {
    const choice = choices[i];
    out.push(`## ${escapeInline(choice?.name ?? r.agent ?? "Default agent")}`, "");
    const answer = answers[i];
    const by = answer === undefined ? undefined : answeredByLine(answer);
    if (by !== undefined) out.push(by, "");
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
