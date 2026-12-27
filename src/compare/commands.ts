import { isJsonRpcError } from "@nimbus-dev/client";
import { NOT_CONNECTED } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import {
  type FanOutResult,
  type GatedFanOut,
  GatewayNotConnected,
  isEgressCancelled,
} from "../egress/gated-client.js";
import { safeTitlePart, stripControls } from "../markdown-text.js";
import {
  type AgentChoice,
  agentChoices,
  compareMeta,
  countProblem,
  validateCompareQuestion,
} from "./picks.js";
import { compareTitle, renderCompare, replyText } from "./render.js";

// Compare Agents…: one question, two to four agents, one always-prompting
// preview, one read-only tab, and a diff of any two answers. Over injected
// deps; no `vscode`.

export interface CompareDeps extends CommandUi {
  connected(): boolean;
  /** The raw `nimbus.agents` value. */
  agents(): unknown;
  selection(): string | undefined;
  pickMany(items: AgentChoice[], placeHolder: string): Promise<AgentChoice[] | undefined>;
  fanOut: GatedFanOut;
  openSettings(): void;
  openDiff(title: string, left: string, right: string): Promise<void>;
  noteTransportFailure(e: unknown): void;
}

const OPEN_SETTINGS = "Open Settings";
const DIFF = "Diff Two Answers";

const isTransportFailure = (e: unknown): boolean =>
  e instanceof Error && !isJsonRpcError(e) && !e.message.startsWith("IPC request timed out");

type Answered = { choice: AgentChoice; text: string };

/** The two answers to diff: the only two, or a pick of each. */
async function pickPair(
  deps: CompareDeps,
  replied: readonly Answered[],
): Promise<readonly Answered[] | undefined> {
  if (replied.length === 2) return replied;
  const items = replied.map((r) => ({
    label: r.choice.label,
    description: r.choice.description,
    r,
  }));
  const first = await deps.pick(items, { placeHolder: "The first answer" });
  if (first === undefined) return undefined;
  const second = await deps.pick(
    items.filter((i) => i !== first),
    { placeHolder: "The answer to compare it with" },
  );
  return second === undefined ? undefined : [first.r, second.r];
}

async function offerDiff(
  deps: CompareDeps,
  choices: readonly AgentChoice[],
  results: readonly FanOutResult[],
): Promise<void> {
  const replied = results.flatMap((r, i) => {
    const text = replyText(r);
    const choice = choices[i];
    return text === undefined || choice === undefined ? [] : [{ choice, text }];
  });
  if (replied.length < 2) return;
  if ((await deps.info("The answers are side by side in the tab.", DIFF)) !== DIFF) return;
  const [a, b] = (await pickPair(deps, replied)) ?? [];
  if (a === undefined || b === undefined) return;
  const name = (c: AgentChoice): string => safeTitlePart(c.name) || "agent";
  await deps.openDiff(
    `${name(a.choice)} ↔ ${name(b.choice)}`,
    stripControls(a.text),
    stripControls(b.text),
  );
}

/** The agents to choose among, or undefined once the settings hint has been offered. */
async function comparable(deps: CompareDeps): Promise<ReturnType<typeof agentChoices> | undefined> {
  const choices = agentChoices(deps.agents());
  if (choices.items.length >= 2) return choices;
  const answer = await deps.info(
    "Add an agent to nimbus.agents to compare it with the default.",
    OPEN_SETTINGS,
  );
  if (answer === OPEN_SETTINGS) deps.openSettings();
  return undefined;
}

type Asked = { question: string; chosen: AgentChoice[] };

/** The question and the agents to ask, or undefined when the user stopped. */
async function ask(deps: CompareDeps): Promise<Asked | undefined> {
  const choices = await comparable(deps);
  if (choices === undefined) return undefined;
  const { items, skipped } = choices;
  const question = await deps.input({
    prompt: "Ask several agents the same question",
    value: deps.selection() ?? "",
    validateInput: validateCompareQuestion,
  });
  if (question === undefined || validateCompareQuestion(question) !== undefined) return undefined;
  const note = skipped > 0 ? ` (${skipped} skipped: a missing, malformed or repeated id)` : "";
  const chosen = await deps.pickMany(items, `Choose two to four agents${note}`);
  if (chosen === undefined) return undefined;
  const problem = countProblem(chosen.length);
  if (problem !== undefined) {
    void deps.warn(problem);
    return undefined;
  }
  return { question, chosen };
}

/** One preview, then every agent; undefined once the user has been told why there are no answers. */
async function fanOut(deps: CompareDeps, asked: Asked): Promise<FanOutResult[] | undefined> {
  const { question, chosen } = asked;
  let results: FanOutResult[] | "cancelled";
  try {
    results = await deps.fanOut(
      question,
      chosen.map((c) => c.agent),
      compareMeta(chosen),
      `Asking ${chosen.length} agents…`,
    );
  } catch (e) {
    if (isEgressCancelled(e)) return undefined;
    if (e instanceof GatewayNotConnected) {
      void deps.info(NOT_CONNECTED);
      return undefined;
    }
    throw e;
  }
  if (results === "cancelled") {
    void deps.info(
      "Stopped waiting. The requests already sent may still finish on the Gateway, and any consent they ask for will still appear.",
    );
    return undefined;
  }
  return results;
}

async function compare(deps: CompareDeps): Promise<void> {
  if (!deps.connected()) {
    void deps.info(NOT_CONNECTED);
    return;
  }
  const asked = await ask(deps);
  if (asked === undefined) return;
  const results = await fanOut(deps, asked);
  if (results === undefined) return;
  for (const r of results)
    if (!r.ok && isTransportFailure(r.error)) deps.noteTransportFailure(r.error);
  const { question, chosen } = asked;
  await deps.open(compareTitle(question), renderCompare(question, chosen, results));
  await offerDiff(deps, chosen, results);
}

export function createCompareCommands(deps: CompareDeps): { compare(): Promise<void> } {
  return { compare: () => compare(deps) };
}
