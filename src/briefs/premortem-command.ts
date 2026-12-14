import { AgentBriefError, AgentTimeoutError, jsonRpcErrorCode } from "@nimbus-dev/client";

import {
  type GatedPremortem,
  GatewayNotConnected,
  isEgressCancelled,
} from "../egress/gated-client.js";
import type { EgressMeta } from "../egress/preflight.js";
import { oneLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import { validateEpicRef } from "./params.js";
import { renderPremortem } from "./render-premortem.js";

// Nimbus: Pre-mortem an Epic…  Requesting it WRITES on the Gateway (paused
// watchers), so it has its own error handler: only the gated call sits inside
// it, and nothing after a successful send can re-send.

export const PREMORTEM_MEMENTO_KEY = "nimbus.premortem.lastEpicRef";
export const PREMORTEM_LATCH_METHOD = "agents.premortem";

const RETRY = "Retry";
const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const NO_AGENT = "This Gateway has no pre-mortem agent";
const TIMEOUT_MESSAGE =
  "The pre-mortem did not answer within 2 minutes. The Gateway may already have created its paused watchers; running it again shows them as already present.";

const EFFECTS =
  "Writes on the Nimbus Gateway: for each service the epic touches, creates two paused watchers (incident coupling, deploy failure). Paused means they watch nothing until you resume them. A watcher you deleted before is not re-created. Nothing asks you again.";
const OMISSION =
  "If the Gateway has a synthesis model configured ([agents]), it may rewrite the brief's text with it — possibly a remote one.";

export interface PremortemDeps {
  gated: GatedPremortem;
  connected(): boolean;
  latch: UnsupportedLatch;
  input(opts: {
    prompt: string;
    value: string;
    validateInput(v: string): string | undefined;
  }): Thenable<string | undefined>;
  memento: { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> };
  open(title: string, content: string): Promise<void>;
  error(msg: string, ...items: string[]): Thenable<string | undefined>;
  now(): number;
  /** Optional diagnostics; the follow-up failures are logged here. */
  log?(msg: string): void;
}

export function premortemMeta(epicRef: string): EgressMeta {
  return {
    action: "Pre-mortem",
    files: [],
    inputs: [`epic: ${epicRef}`],
    title: `Pre-mortem ${oneLine(epicRef)}? This writes on the Gateway.`,
    effects: [EFFECTS],
    omissions: [OMISSION],
  };
}

type Outcome =
  | { kind: "ok"; brief: Awaited<ReturnType<GatedPremortem>> }
  | { kind: "retry" }
  | { kind: "stop" };

export async function runPremortem(deps: PremortemDeps): Promise<void> {
  const latched = deps.latch.get(PREMORTEM_LATCH_METHOD);
  if (latched !== undefined) {
    await deps.error(oneLine(latched));
    return;
  }
  if (!deps.connected()) {
    await deps.error(NOT_CONNECTED);
    return;
  }
  const stored = deps.memento.get(PREMORTEM_MEMENTO_KEY);
  const raw = await deps.input({
    prompt:
      "Epic to pre-mortem — a Jira key (PROJ-120), jira:KEY, linear:<ref> or a linear.app URL",
    value: typeof stored === "string" ? stored : "",
    validateInput: (v) => {
      const r = validateEpicRef(v);
      return r.ok ? undefined : r.reason;
    },
  });
  if (raw === undefined) return;
  const parsed = validateEpicRef(raw);
  if (!parsed.ok) return;
  const { epicRef } = parsed;

  const send = async (): Promise<Outcome> => {
    try {
      const brief = await deps.gated(
        epicRef,
        premortemMeta(epicRef),
        `Nimbus: pre-mortem of ${oneLine(epicRef)}…`,
      );
      return { kind: "ok", brief };
    } catch (e) {
      return fail(e);
    }
  };

  const fail = async (e: unknown): Promise<Outcome> => {
    if (isEgressCancelled(e)) return { kind: "stop" };
    if (e instanceof GatewayNotConnected) {
      await deps.error(NOT_CONNECTED);
      return { kind: "stop" };
    }
    if (isMethodNotFound(e)) {
      deps.latch.set(PREMORTEM_LATCH_METHOD, NO_AGENT);
      await deps.error(NO_AGENT);
      return { kind: "stop" };
    }
    if (jsonRpcErrorCode(e) === -32602 || e instanceof AgentBriefError) {
      await deps.error(oneLine(errText(e)));
      return { kind: "stop" };
    }
    const message = e instanceof AgentTimeoutError ? TIMEOUT_MESSAGE : oneLine(errText(e));
    const answer = await deps.error(message, RETRY);
    return answer === RETRY ? { kind: "retry" } : { kind: "stop" };
  };

  let outcome = await send();
  while (outcome.kind === "retry") outcome = await send();
  if (outcome.kind !== "ok") return;

  // The send succeeded: nothing below may answer with Retry.
  try {
    await deps.memento.update(PREMORTEM_MEMENTO_KEY, epicRef);
  } catch (e) {
    deps.log?.(`pre-mortem succeeded but remembering the epic failed: ${errText(e)}`);
  }
  try {
    await deps.open(
      `Pre-mortem — ${oneLine(epicRef)}.md`,
      renderPremortem(outcome.brief, deps.now()),
    );
  } catch (e) {
    deps.log?.(`pre-mortem succeeded but opening the tab failed: ${errText(e)}`);
    await deps.error(
      `The pre-mortem ran and may have written watchers, but its report could not be shown: ${oneLine(errText(e))}`,
    );
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
