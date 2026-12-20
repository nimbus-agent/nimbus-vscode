import type { IncidentSummary, OncallBrief, OncallParams } from "@nimbus-dev/client";
import { AgentTimeoutError, jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import {
  type GatedOncallBrief,
  GatewayNotConnected,
  isEgressCancelled,
} from "../egress/gated-client.js";
import { errMsg } from "../logging.js";
import { oneLine, plainLine } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import {
  type OncallTarget,
  oncallMeta,
  oncallParams,
  oncallPickItems,
  targetForSummary,
  validateOncallService,
} from "./oncall-input.js";
import { ONCALL_BRIEF_TITLE, renderOncall } from "./render-oncall.js";

// Nimbus: On-call brief — pick → validate → gated send → render → open, over
// injected deps. Its own error handler, not `contain`: refusals are told apart
// and offer a new choice rather than Retry. Only the gated call sits inside it,
// so a render or open failure is never shown as a Gateway failure. The
// Gateway's message for the ERR_ONCALL_* refusals names a CLI flag
// (`--incident`), so it is logged, never shown.

export const ONCALL_LATCH_METHOD = "agents.oncall";
export const ONCALL_AGENT_UNSUPPORTED =
  "This Gateway has no on-call agent — update the Nimbus Gateway (7.22 or later).";
export const ONCALL_PROGRESS = "Nimbus: building the on-call brief…";
export const CHOOSE = "Choose an Incident…";
export const ONCALL_PICK_PLACEHOLDER = "Brief which incident?";
export const ONCALL_SERVICE_PROMPT = "Service to brief — its Nimbus service id";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";
export const ONCALL_TIMEOUT_MESSAGE = "The on-call brief did not answer within 2 minutes.";
const NO_ACTIVE_FOR_ME =
  "No active incident is assigned to you in the Nimbus index. The index counts an incident active until it has synced it resolved.";
const IDENTITY_UNRESOLVED =
  'Nimbus could not tell which indexed person you are, so it cannot find the incidents assigned to you. Set me_person_id under [user] in nimbus.toml ("nimbus people list" shows yours), or choose an incident or a service.';
const INCIDENT_NOT_FOUND = "That incident is no longer in the Nimbus index.";
const NOTIFY_MAX = 80;

export interface OncallBriefDeps extends CommandUi {
  gated: GatedOncallBrief;
  connected(): boolean;
  listOpen(): Promise<
    { ok: true; records: readonly IncidentSummary[] } | { ok: false; reason: string }
  >;
  resolveRow(arg: unknown): IncidentSummary | undefined;
  firstDeclaredService(): string | undefined;
  latch: UnsupportedLatch;
}

type Outcome = "retry" | "choose" | "stop";

export async function runOncallBrief(deps: OncallBriefDeps, arg?: unknown): Promise<void> {
  const latched = deps.latch.get(ONCALL_LATCH_METHOD);
  if (latched !== undefined) {
    void deps.warn(latched);
    return;
  }
  if (!deps.connected()) {
    void deps.info(NOT_CONNECTED);
    return;
  }

  const row = arg === undefined ? undefined : deps.resolveRow(arg);
  let target: OncallTarget | undefined = row === undefined ? undefined : targetForSummary(row);
  target ??= await choose(deps);

  while (target !== undefined) {
    const params = oncallParams(target);
    const meta = oncallMeta(target);
    let brief: OncallBrief;
    try {
      brief = await deps.gated(params, meta, ONCALL_PROGRESS);
    } catch (e) {
      const outcome = await fail(deps, e, params);
      if (outcome === "stop") return;
      if (outcome === "choose") target = await choose(deps);
      continue;
    }
    // The send succeeded: nothing below may answer with Retry.
    try {
      await deps.open(ONCALL_BRIEF_TITLE, renderOncall(brief, deps.now(), deps.safeUrl));
    } catch (e) {
      deps.log.error(`on-call brief arrived but the tab could not be shown: ${oneLine(errMsg(e))}`);
      void deps.error(
        `The on-call brief arrived but could not be shown: ${plainLine(errMsg(e), NOTIFY_MAX)}`,
      );
    }
    return;
  }
}

async function choose(deps: OncallBriefDeps): Promise<OncallTarget | undefined> {
  const list = await deps.listOpen();
  const picked = await deps.pick(oncallPickItems(list, deps.now()), {
    placeHolder: ONCALL_PICK_PLACEHOLDER,
  });
  const choice = picked?.choice;
  if (choice === undefined) return undefined;
  if (choice.kind !== "service") return choice;
  const raw = await deps.input({
    prompt: ONCALL_SERVICE_PROMPT,
    value: deps.firstDeclaredService() ?? "",
    validateInput: validateOncallService,
  });
  if (raw === undefined || validateOncallService(raw) !== undefined) return undefined;
  return { kind: "service", service: raw.trim() };
}

async function fail(deps: OncallBriefDeps, e: unknown, sent: OncallParams): Promise<Outcome> {
  if (isEgressCancelled(e)) return "stop";
  if (e instanceof GatewayNotConnected) {
    void deps.info(NOT_CONNECTED);
    return "stop";
  }
  if (isMethodNotFound(e)) {
    deps.latch.set(ONCALL_LATCH_METHOD, ONCALL_AGENT_UNSUPPORTED);
    void deps.warn(ONCALL_AGENT_UNSUPPORTED);
    return "stop";
  }
  // Keyed on the token alone, whatever code it arrives under: its text names a
  // CLI flag and must never be shown.
  const refusal = oncallRefusal(rpcErrorToken(e), sent);
  if (refusal !== undefined) {
    deps.log.info(`agents.oncall refused: ${oneLine(errMsg(e))}`);
    const answer =
      refusal.kind === "warn"
        ? await deps.warn(refusal.message, CHOOSE)
        : await deps.info(refusal.message, CHOOSE);
    return answer === CHOOSE ? "choose" : "stop";
  }
  if (jsonRpcErrorCode(e) === -32602) {
    deps.log.warn(`agents.oncall rejected the request: ${oneLine(errMsg(e))}`);
    void deps.error(plainLine(errMsg(e), NOTIFY_MAX));
    return "stop";
  }
  const message =
    e instanceof AgentTimeoutError
      ? ONCALL_TIMEOUT_MESSAGE
      : `Nimbus On-call brief failed: ${plainLine(errMsg(e), NOTIFY_MAX)}`;
  return (await deps.error(message, RETRY)) === RETRY ? "retry" : "stop";
}

function noActiveMessage(sent: OncallParams): string {
  if (sent.incidentId !== undefined) return INCIDENT_NOT_FOUND;
  if (sent.service !== undefined) {
    return `No active incident on ${plainLine(sent.service, 64)} in the Nimbus index.`;
  }
  return NO_ACTIVE_FOR_ME;
}

/** The Gateway's on-call refusals as the editor words them; its own text names a CLI flag. */
export function oncallRefusal(
  token: string | undefined,
  sent: OncallParams,
): { kind: "info" | "warn"; message: string } | undefined {
  switch (token) {
    case "ERR_ONCALL_NO_ACTIVE_INCIDENT":
      return {
        kind: "info",
        message: noActiveMessage(sent),
      };
    case "ERR_ONCALL_IDENTITY_UNRESOLVED":
      return { kind: "warn", message: IDENTITY_UNRESOLVED };
    case "ERR_ONCALL_INCIDENT_NOT_FOUND":
      return { kind: "info", message: INCIDENT_NOT_FOUND };
    default:
      return undefined;
  }
}
