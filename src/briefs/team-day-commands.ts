import type { ExcellenceBrief, ServiceView } from "@nimbus-dev/client";
import { AgentTimeoutError, jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import {
  type GatedTeamDayBriefs,
  GatewayNotConnected,
  isEgressCancelled,
} from "../egress/gated-client.js";
import { errMsg } from "../logging.js";
import { oneLine, plainLine } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import { briefSpec } from "./catalog.js";
import {
  type ExcellenceScope,
  excellenceMeta,
  excellenceParams,
  excellenceScopeItems,
  excellenceWindowItems,
  type ScopeList,
  type WindowChoice,
} from "./excellence-input.js";
import type { RenderedBrief } from "./render.js";
import { renderExcellence } from "./render-excellence.js";
import { OTHER_SUBJECT, renderNegotiate } from "./render-negotiate.js";
import { renderStandup } from "./render-standup.js";
import {
  negotiateMeta,
  negotiateWindowItems,
  standupMeta,
  standupWindowItems,
} from "./self-window.js";

// My standup, My contribution record and How are our services doing? — the
// connection check, the pick, the gated send, the error mapping, the render
// and the open, over injected deps. Each brief has its own handler, not
// `contain`: refusals are told apart, and only the gated call sits inside the
// `try`, so a render or open failure never offers Retry. None of the three
// takes an argument: the contribution record is only ever about you.

export const STANDUP_METHOD = "agents.standup";
export const NEGOTIATE_METHOD = "agents.negotiate";
export const EXCELLENCE_METHOD = "agents.excellence";

export const STANDUP_UNSUPPORTED =
  "This Gateway has no standup agent — update the Nimbus Gateway (7.21 or later).";
export const NEGOTIATE_UNSUPPORTED =
  "This Gateway has no contribution-record agent — update the Nimbus Gateway (2.2 or later).";
export const EXCELLENCE_UNSUPPORTED =
  "This Gateway has no service-health agent — update the Nimbus Gateway (11.25 or later).";

export const STANDUP_PROGRESS = "Nimbus: building your standup…";
export const NEGOTIATE_PROGRESS = "Nimbus: gathering your contribution record…";
export const EXCELLENCE_PROGRESS = "Nimbus: measuring your services…";

export const STANDUP_IDENTITY_UNRESOLVED =
  "Nimbus could not tell which indexed person you are, so it cannot build your standup. Set me_person_id under [user] in the Gateway's nimbus.toml (nimbus people list shows your id), or make git config user.email on the Gateway's machine the address your commits use.";

export const CHOOSE_SERVICE = "Choose a Service…";

export const STANDUP_PICK_PLACEHOLDER = "Your standup over which window?";
export const NEGOTIATE_PICK_PLACEHOLDER = "Your contribution record over which window?";
export const EXCELLENCE_SCOPE_PLACEHOLDER = "Which services?";
export const EXCELLENCE_WINDOW_PLACEHOLDER = "Over which window?";

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";
const NOTIFY_MAX = 80;
export const STANDUP_IDENTITY_TOKEN = "ERR_STANDUP_IDENTITY_UNRESOLVED";
export const NOT_DECLARED = "is not a declared service";

export type TeamDayId = "standup" | "negotiate" | "excellence";

export function teamDayTitle(id: TeamDayId): string {
  return `Nimbus — ${briefSpec(id).label}.md`;
}

export interface TeamDaySelf {
  personId: string | null;
  displayName: string | null;
}

export interface TeamDayDeps extends CommandUi {
  gated: GatedTeamDayBriefs;
  connected(): boolean;
  latch: UnsupportedLatch;
  services(): Promise<ScopeList>;
  onSelf?(self: TeamDaySelf): void;
}

export interface TeamDayCommands {
  standup(): Promise<void>;
  negotiate(): Promise<void>;
  excellence(): Promise<void>;
}

/** What one brief's flow needs to know about itself. */
interface BriefInfo {
  id: TeamDayId;
  method: string;
  unsupported: string;
}

type Outcome = "retry" | "choose" | "stop";

/** What a successful send produced: a tab, or nothing to open, and who "you" are. */
type Shown = { rendered: RenderedBrief | undefined; self: TeamDaySelf | undefined };

const STANDUP: BriefInfo = {
  id: "standup",
  method: STANDUP_METHOD,
  unsupported: STANDUP_UNSUPPORTED,
};
const NEGOTIATE: BriefInfo = {
  id: "negotiate",
  method: NEGOTIATE_METHOD,
  unsupported: NEGOTIATE_UNSUPPORTED,
};
const EXCELLENCE: BriefInfo = {
  id: "excellence",
  method: EXCELLENCE_METHOD,
  unsupported: EXCELLENCE_UNSUPPORTED,
};

export function createTeamDayCommands(deps: TeamDayDeps): TeamDayCommands {
  // Each member ignores whatever a caller passes: none forwards an argument.
  return {
    standup: () => runStandup(deps),
    negotiate: () => runNegotiate(deps),
    excellence: () => runExcellence(deps),
  };
}

/** A latched method, then the connection: both said before any pick or preview. */
function ready(deps: TeamDayDeps, info: BriefInfo): boolean {
  const latched = deps.latch.get(info.method);
  if (latched !== undefined) {
    void deps.warn(latched);
    return false;
  }
  if (!deps.connected()) {
    void deps.info(NOT_CONNECTED);
    return false;
  }
  return true;
}

function rec(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function selfFrom(v: unknown): TeamDaySelf {
  const r = rec(v);
  return { personId: strOrNull(r.personId), displayName: strOrNull(r.displayName) };
}

async function runStandup(deps: TeamDayDeps): Promise<void> {
  if (!ready(deps, STANDUP)) return;
  const w = await deps.pick(standupWindowItems(), { placeHolder: STANDUP_PICK_PLACEHOLDER });
  if (w === undefined) return;
  await sendSelf(deps, STANDUP, async () => {
    const brief = await deps.gated.standup(w.params, standupMeta(w), STANDUP_PROGRESS);
    return () => ({
      rendered: renderStandup(brief, deps.now(), deps.safeUrl),
      self: selfFrom(rec(brief).identity),
    });
  });
}

async function runNegotiate(deps: TeamDayDeps): Promise<void> {
  if (!ready(deps, NEGOTIATE)) return;
  const w = await deps.pick(negotiateWindowItems(), { placeHolder: NEGOTIATE_PICK_PLACEHOLDER });
  if (w === undefined) return;
  await sendSelf(deps, NEGOTIATE, async () => {
    const brief = await deps.gated.negotiate(w.params, negotiateMeta(w), NEGOTIATE_PROGRESS);
    return () => ({
      rendered: renderNegotiate(brief, deps.now(), deps.safeUrl),
      self: selfFrom(rec(brief).subject),
    });
  });
}

/**
 * The standup's and the contribution record's send loop. `send` holds only the
 * gated call; it returns the render as a thunk, run after the `try`.
 */
async function sendSelf(
  deps: TeamDayDeps,
  info: BriefInfo,
  send: () => Promise<() => Shown>,
): Promise<void> {
  for (;;) {
    let show: () => Shown;
    try {
      show = await send();
    } catch (e) {
      if ((await fail(deps, info, e)) === "retry") continue;
      return;
    }
    await present(deps, info, show);
    return;
  }
}

async function runExcellence(deps: TeamDayDeps): Promise<void> {
  if (!ready(deps, EXCELLENCE)) return;
  // Services the Gateway refused as undeclared in this run: the catalog's
  // `declared` can lag the Gateway's config, so a reopen must not offer them.
  const refused = new Set<string>();
  let scope = await chooseScope(deps, refused);
  if (scope === undefined) return;
  const w = await deps.pick(excellenceWindowItems(), {
    placeHolder: EXCELLENCE_WINDOW_PLACEHOLDER,
  });
  if (w === undefined) return;

  while (scope !== undefined) {
    const attempt = await sendExcellence(deps, scope, w);
    if (attempt.kind === "shown") {
      await present(deps, EXCELLENCE, attempt.show);
      return;
    }
    if (attempt.outcome === "stop") return;
    if (attempt.outcome === "choose") {
      if (attempt.service !== undefined) refused.add(attempt.service);
      scope = await chooseScope(deps, refused);
    }
  }
}

type ExcellenceAttempt =
  | { kind: "shown"; show: () => Shown }
  | { kind: "failed"; outcome: Outcome; service: string | undefined };

/** One gated send: only the call sits inside the `try`; the render is a thunk. */
async function sendExcellence(
  deps: TeamDayDeps,
  scope: ExcellenceScope,
  w: WindowChoice,
): Promise<ExcellenceAttempt> {
  const params = excellenceParams(scope, w);
  let brief: ExcellenceBrief;
  try {
    brief = await deps.gated.excellence(params, excellenceMeta(scope, w), EXCELLENCE_PROGRESS);
  } catch (e) {
    const outcome = await fail(deps, EXCELLENCE, e, params.service);
    return { kind: "failed", outcome, service: params.service };
  }
  return { kind: "shown", show: () => ({ rendered: renderExcellence(brief), self: undefined }) };
}

/** Re-reads the catalog on every call, so a reopened pick is current. */
async function chooseScope(
  deps: TeamDayDeps,
  refused: ReadonlySet<string>,
): Promise<ExcellenceScope | undefined> {
  const list = withoutRefused(await deps.services(), refused);
  const picked = await deps.pick(excellenceScopeItems(list), {
    placeHolder: EXCELLENCE_SCOPE_PLACEHOLDER,
  });
  return picked?.scope;
}

/**
 * A refused service is marked undeclared rather than removed, so it is not
 * offered as a service while its owners still count towards their teams.
 */
function withoutRefused(list: ScopeList, refused: ReadonlySet<string>): ScopeList {
  if (!list.ok || refused.size === 0) return list;
  const mark = (s: ServiceView): ServiceView => (refused.has(s.id) ? { ...s, declared: false } : s);
  return { ok: true, repo: list.repo.map(mark), all: list.all.map(mark) };
}

/** Render, log what was withheld, open, and only then hand on who "you" are. */
async function present(deps: TeamDayDeps, info: BriefInfo, show: () => Shown): Promise<void> {
  const label = briefSpec(info.id).label;
  let self: TeamDaySelf | undefined;
  let other = false;
  try {
    const shown = show();
    if (shown.rendered === undefined) {
      deps.log.info(`${info.method} returned a record about another person; nothing was opened`);
      other = true;
    } else {
      for (const note of shown.rendered.redacted) {
        deps.log.info(`${info.method} note withheld from the tab: ${oneLine(note)}`);
      }
      await deps.open(teamDayTitle(info.id), shown.rendered.markdown);
      self = shown.self;
    }
  } catch (e) {
    deps.log.error(`${info.method} arrived but the tab could not be shown: ${oneLine(errMsg(e))}`);
    void deps.error(`${label} arrived but could not be shown: ${plainLine(errMsg(e), NOTIFY_MAX)}`);
    return;
  }
  // Warned after the try, so no promise is left pending inside it.
  if (other) {
    void deps.warn(OTHER_SUBJECT);
    return;
  }
  // The tab is open: a failure handing on who you are is the extension's own,
  // and must not read as the brief failing.
  if (self === undefined) return;
  try {
    deps.onSelf?.(self);
  } catch (e) {
    deps.log.warn(`${info.method}: could not record who you are: ${oneLine(errMsg(e))}`);
  }
}

/** The JSON-RPC code, when there is one, for a log line: never the message. */
function codeSuffix(e: unknown): string {
  const code = jsonRpcErrorCode(e);
  return code === null ? "" : ` (code ${code})`;
}

async function fail(
  deps: TeamDayDeps,
  info: BriefInfo,
  e: unknown,
  service?: string,
): Promise<Outcome> {
  const label = briefSpec(info.id).label;
  if (isEgressCancelled(e)) return "stop";
  if (e instanceof GatewayNotConnected) {
    void deps.info(NOT_CONNECTED);
    return "stop";
  }
  // A token is matched before any code; the Gateway's own text names the
  // wrong config key, so it is logged and never shown.
  if (info.id === "standup" && rpcErrorToken(e) === STANDUP_IDENTITY_TOKEN) {
    deps.log.info(`${info.method} refused: ${oneLine(errMsg(e))}`);
    void deps.warn(STANDUP_IDENTITY_UNRESOLVED);
    return "stop";
  }
  if (isMethodNotFound(e)) {
    deps.log.info(`${info.method} is not on this Gateway${codeSuffix(e)}; latched`);
    deps.latch.set(info.method, info.unsupported);
    void deps.warn(info.unsupported);
    return "stop";
  }
  if (jsonRpcErrorCode(e) === -32602) {
    if (info.id === "excellence" && service !== undefined && errMsg(e).includes(NOT_DECLARED)) {
      deps.log.info(`${info.method} refused: ${oneLine(errMsg(e))}`);
      const answer = await deps.info(
        `${plainLine(service, NOTIFY_MAX)} is not declared in the Gateway's config, so Nimbus cannot measure it. Choose another service.`,
        CHOOSE_SERVICE,
      );
      return answer === CHOOSE_SERVICE ? "choose" : "stop";
    }
    deps.log.info(`${info.method} rejected the request: ${oneLine(errMsg(e))}`);
    void deps.error(plainLine(errMsg(e), NOTIFY_MAX));
    return "stop";
  }
  let message: string;
  if (e instanceof AgentTimeoutError) {
    deps.log.warn(`${info.method} timed out`);
    message = `${label} did not answer within 2 minutes.`;
  } else {
    deps.log.warn(`${info.method} failed${codeSuffix(e)}`);
    message = `Nimbus ${label} failed: ${plainLine(errMsg(e), NOTIFY_MAX)}`;
  }
  return (await deps.error(message, RETRY)) === RETRY ? "retry" : "stop";
}
