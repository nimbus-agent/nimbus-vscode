import { isJsonRpcError } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import {
  type FanOutResult,
  type GatedFanOut,
  GatewayNotConnected,
  isEgressCancelled,
} from "../egress/gated-client.js";
import { safeTitlePart } from "../markdown-text.js";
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

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const OPEN_SETTINGS = "Open Settings";
const DIFF = "Diff Two Answers";

const isTransportFailure = (e: unknown): boolean =>
  e instanceof Error && !isJsonRpcError(e) && !e.message.startsWith("IPC request timed out");

export function createCompareCommands(deps: CompareDeps): { compare(): Promise<void> } {
  async function offerDiff(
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
    let pair = replied;
    if (replied.length > 2) {
      const items = replied.map((r) => ({
        label: r.choice.label,
        description: r.choice.description,
        r,
      }));
      const first = await deps.pick(items, { placeHolder: "The first answer" });
      if (first === undefined) return;
      const second = await deps.pick(
        items.filter((i) => i !== first),
        { placeHolder: "The answer to compare it with" },
      );
      if (second === undefined) return;
      pair = [first.r, second.r];
    }
    const [a, b] = pair;
    if (a === undefined || b === undefined) return;
    const name = (c: AgentChoice): string => safeTitlePart(c.name) || "agent";
    await deps.openDiff(`${name(a.choice)} ↔ ${name(b.choice)}`, a.text, b.text);
  }

  return {
    async compare(): Promise<void> {
      if (!deps.connected()) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      const { items, skipped } = agentChoices(deps.agents());
      if (items.length < 2) {
        if (
          (await deps.info(
            "Add an agent to nimbus.agents to compare it with the default.",
            OPEN_SETTINGS,
          )) === OPEN_SETTINGS
        ) {
          deps.openSettings();
        }
        return;
      }
      const question = await deps.input({
        prompt: "Ask several agents the same question",
        value: deps.selection() ?? "",
        validateInput: validateCompareQuestion,
      });
      if (question === undefined || validateCompareQuestion(question) !== undefined) return;
      const note = skipped > 0 ? ` (${skipped} skipped: a missing, malformed or repeated id)` : "";
      const chosen = await deps.pickMany(items, `Choose two to four agents${note}`);
      if (chosen === undefined) return;
      const problem = countProblem(chosen.length);
      if (problem !== undefined) {
        void deps.warn(problem);
        return;
      }
      let results: FanOutResult[] | "cancelled";
      try {
        results = await deps.fanOut(
          question,
          chosen.map((c) => c.agent),
          compareMeta(chosen),
          `Asking ${chosen.length} agents…`,
        );
      } catch (e) {
        if (isEgressCancelled(e)) return;
        if (e instanceof GatewayNotConnected) {
          void deps.info(NOT_CONNECTED);
          return;
        }
        throw e;
      }
      if (results === "cancelled") {
        void deps.info(
          "Stopped waiting. The requests already sent may still finish on the Gateway, and any consent they ask for will still appear.",
        );
        return;
      }
      for (const r of results)
        if (!r.ok && isTransportFailure(r.error)) deps.noteTransportFailure(r.error);
      await deps.open(compareTitle(question), renderCompare(question, chosen, results));
      await offerDiff(chosen, results);
    },
  };
}
