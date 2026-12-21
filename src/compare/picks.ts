import type { EgressMeta } from "../egress/preflight.js";
import { noCodicons, plainLine } from "../markdown-text.js";

// Pure: the question's check, the agents offered for a comparison, and the
// preview's description of the fan-out. No `vscode`.

const QUESTION_MAX = 4000;
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LABEL_MAX = 80;
const DEFAULT_DISPLAY = "Default agent (the Gateway's default)";

/**
 * Gateway 12.7.4 ignores `agent.invoke`'s `agent`: seen 2026-12-21, no agent,
 * `oncall` and an unknown id each answered from the same prompt. The editor
 * cannot tell from an answer which agent gave it, so it says so every time
 * (a Gateway ask in docs/ROADMAP.md).
 */
export const AGENT_CHOICE_CAVEAT =
  "Some Gateways, 12.7.4 among them, do not apply the agent choice and answer every request with their default agent, so the answers may differ only by chance.";

export type AgentChoice = {
  /** The pick's label, escaped for a Quick Pick. */
  label: string;
  description: string;
  /** `undefined` sends no `agent`: the Gateway's default. */
  agent: string | undefined;
  /** Plain text naming the agent, for the preview and the tab. */
  display: string;
  /** The unescaped label, for a heading. */
  name: string;
};

export function validateCompareQuestion(s: string): string | undefined {
  if (s.trim() === "") return "Type a question.";
  if (s.length > QUESTION_MAX) return `A question is at most ${QUESTION_MAX} characters.`;
  return undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function agentChoices(raw: unknown): { items: AgentChoice[]; skipped: number } {
  const items: AgentChoice[] = [
    {
      label: "Default agent",
      description: "the Gateway's default",
      agent: undefined,
      display: DEFAULT_DISPLAY,
      name: "Default agent",
    },
  ];
  let skipped = 0;
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    const id = isRecord(entry) ? entry["id"] : undefined;
    if (typeof id !== "string" || !AGENT_ID.test(id) || seen.has(id)) {
      skipped++;
      continue;
    }
    seen.add(id);
    const rawLabel = isRecord(entry) ? entry["label"] : undefined;
    const name = plainLine(
      typeof rawLabel === "string" && rawLabel.trim() !== "" ? rawLabel : id,
      LABEL_MAX,
    );
    items.push({
      label: noCodicons(name),
      description: id,
      agent: id,
      display: `${name} (${id})`,
      name,
    });
  }
  return { items, skipped };
}

export function countProblem(n: number): string | undefined {
  if (n < 2) return "Choose at least two agents to compare.";
  if (n > 4) return "Choose at most four agents to compare.";
  return undefined;
}

export function compareMeta(choices: readonly AgentChoice[]): EgressMeta {
  const n = choices.length;
  return {
    action: "Compare Agents",
    title: `Send this to ${n} Nimbus agents?`,
    files: [],
    inputs: choices.map((c) => c.display),
    omissions: [
      `The same text is sent as ${n} separate requests, one per agent, and the Gateway records each in its egress ledger.`,
      AGENT_CHOICE_CAVEAT,
    ],
  };
}
