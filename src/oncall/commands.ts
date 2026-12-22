import type { OncallHandoffParams, OncallHandoffResult, ServiceView } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import { NOT_CONNECTED, RETRY, readyClient } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { oneLine, plainLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import { pickServiceName } from "../service-pick.js";
import {
  FROM_PROMPT,
  type HandoffChoice,
  handoffWindowItems,
  reopenTarget,
  SERVICE_PROMPT,
  UNTIL_PROMPT,
  validateHandoffService,
  validateHandoffTime,
} from "./handoff-window.js";
import { ONCALL_NOW_METHOD, ONCALL_NOW_UNSUPPORTED, type OncallRead } from "./now-cache.js";
import { HANDOFF_TITLE, renderHandoff } from "./render-handoff.js";
import { oncallForTitle, renderOncallNow, renderOncallNowFor } from "./render-now.js";

export const ONCALL_HANDOFF_METHOD = "oncall.handoff";
export const ONCALL_HANDOFF_UNSUPPORTED =
  "This Gateway has no on-call handoff — update the Nimbus Gateway (10.65 or later), or it was started without a local index.";
export const ONCALL_NOW_TITLE = "On call now.md";
export const HANDOFF_PROGRESS = "Reading the handoff from the index…";

export interface OncallCommandDeps extends CommandUi {
  readNow(): Promise<OncallRead>;
  client(): { oncallHandoff(p: OncallHandoffParams): Promise<OncallHandoffResult> } | undefined;
  latch: UnsupportedLatch;
  firstDeclaredService(): string | undefined;
  /** Who is on call for one service; `ignoreBackoff` for an explicit Retry. */
  readNowFor(service: string, opts?: { ignoreBackoff?: true }): Promise<OncallRead>;
  /** The catalog's services for the pick, this repository's first; undefined without one. */
  services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>;
}

const CHOOSE_ANOTHER = "Choose Another…";
const SERVICE_PICK = "Who is on call for which service?";
const NAME_PROMPT = "A service id or name, a PagerDuty service id, or a schedule or policy name";
const REJECTED = "Nimbus: the Gateway did not accept that service name.";

/** `{ service }` from a panel row or another caller: one line, 1–128 characters, trimmed. */
export function serviceArg(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null || !Object.hasOwn(arg, "service")) return undefined;
  const v: unknown = (arg as { service?: unknown }).service;
  if (typeof v !== "string" || validateHandoffService(v) !== undefined) return undefined;
  return v.trim();
}

type CustomEntry = { since: string; until: string; service?: string };
type HandoffClient = NonNullable<ReturnType<OncallCommandDeps["client"]>>;
/** What follows one handoff request. */
type Next = { action: "retry" } | { action: "reopen"; complaint: string } | { action: "stop" };

function customParams(c: CustomEntry): OncallHandoffParams {
  return {
    since: c.since,
    ...(c.until !== "" ? { until: c.until } : {}),
    ...(c.service !== undefined ? { service: c.service } : {}),
  };
}

/**
 * Says why a read did not answer; true when the user asked to retry. `rejected`
 * is what a request the Gateway refused as invalid is reported with.
 */
async function unanswered(
  deps: OncallCommandDeps,
  r: Exclude<OncallRead, { kind: "ok" }>,
  rejected: (message: string) => void,
): Promise<boolean> {
  switch (r.kind) {
    case "disconnected":
      void deps.info(NOT_CONNECTED);
      return false;
    case "unsupported":
      void deps.warn(r.message || ONCALL_NOW_UNSUPPORTED);
      return false;
    case "failed": {
      const msg = oneLine(r.message);
      if (r.code === -32602) {
        rejected(msg);
        return false;
      }
      const choice = await deps.warn(`Nimbus: could not read who is on call: ${msg}`, RETRY);
      return choice === RETRY;
    }
  }
}

async function showNow(deps: OncallCommandDeps): Promise<void> {
  for (;;) {
    const r = await deps.readNow();
    if (r.kind === "ok") {
      await deps.open(ONCALL_NOW_TITLE, renderOncallNow(r.result, deps.now()));
      return;
    }
    const retry = await unanswered(deps, r, (msg) => {
      deps.log.warn(`oncall.now rejected the request: ${msg}`);
      void deps.error(msg);
    });
    if (!retry) return;
  }
}

function pickService(deps: OncallCommandDeps): Promise<string | undefined> {
  return pickServiceName(deps, {
    placeHolder: SERVICE_PICK,
    prompt: NAME_PROMPT,
    validate: validateHandoffService,
    maxLabel: 128,
  });
}

/** Another service to ask about, when nothing matched this one and the user wants to. */
async function anotherService(
  deps: OncallCommandDeps,
  service: string,
): Promise<string | undefined> {
  const choice = await deps.info(
    `Nimbus: no rotation matched to ${plainLine(service, 60)}.`,
    CHOOSE_ANOTHER,
  );
  return choice === CHOOSE_ANOTHER ? pickService(deps) : undefined;
}

/** The service a row named, or one asked for; undefined once there is nothing to ask. */
async function serviceFor(deps: OncallCommandDeps, arg: unknown): Promise<string | undefined> {
  const given = serviceArg(arg);
  if (given !== undefined) return given;
  if (readyClient(deps, ONCALL_NOW_METHOD) === undefined) return undefined;
  return pickService(deps);
}

async function showNowFor(deps: OncallCommandDeps, arg: unknown): Promise<void> {
  let service = await serviceFor(deps, arg);
  if (service === undefined) return;
  let retry = false;
  for (;;) {
    const name: string = service;
    const r = await deps.readNowFor(name, retry ? { ignoreBackoff: true } : undefined);
    retry = false;
    if (r.kind === "ok") {
      await deps.open(oncallForTitle(name), renderOncallNowFor(r.result, name, deps.now()));
      if (r.result.status !== "no_match") return;
      const next = await anotherService(deps, name);
      if (next === undefined) return;
      service = next;
      continue;
    }
    retry = await unanswered(deps, r, (msg) => {
      deps.log.warn(`oncall.now rejected "${plainLine(name, 60)}": ${msg}`);
      void deps.error(REJECTED);
    });
    if (!retry) return;
  }
}

async function handoffError(
  deps: OncallCommandDeps,
  e: unknown,
  client: HandoffClient,
  hasCustomEntry: boolean,
): Promise<Next> {
  if (isMethodNotFound(e)) {
    // An answer from a connection that has since been replaced says
    // nothing about this one: ask the current Gateway instead.
    if (deps.client() !== client) return { action: "retry" };
    deps.latch.set(ONCALL_HANDOFF_METHOD, ONCALL_HANDOFF_UNSUPPORTED);
    void deps.warn(ONCALL_HANDOFF_UNSUPPORTED);
    return { action: "stop" };
  }
  const msg = oneLine(errMsg(e));
  if (jsonRpcErrorCode(e) === -32602) {
    deps.log.warn(`oncall.handoff rejected the window: ${msg}`);
    if (!hasCustomEntry) {
      void deps.error(msg);
      return { action: "stop" };
    }
    return { action: "reopen", complaint: msg };
  }
  const choice = await deps.error(`Nimbus: could not read the handoff: ${msg}`, RETRY);
  return choice === RETRY ? { action: "retry" } : { action: "stop" };
}

/** One request: opens the tab, or says what to do next. */
async function requestHandoff(
  deps: OncallCommandDeps,
  params: OncallHandoffParams,
  hasCustomEntry: boolean,
): Promise<Next> {
  const client = readyClient(deps, ONCALL_HANDOFF_METHOD);
  if (client === undefined) return { action: "stop" };
  // Only the read sits in the try: a render or open failure is not a failed
  // read, and its Retry would re-send a request that already succeeded.
  let result: OncallHandoffResult;
  try {
    result = await deps.withProgress(HANDOFF_PROGRESS, () => client.oncallHandoff(params));
  } catch (e) {
    return handoffError(deps, e, client, hasCustomEntry);
  }
  await deps.open(HANDOFF_TITLE, renderHandoff(result, params, deps.now(), deps.safeUrl));
  return { action: "stop" };
}

/** Sends one handoff. `custom` is set for a custom window: a -32602 asks again. */
async function send(
  deps: OncallCommandDeps,
  initial: OncallHandoffParams,
  custom: CustomEntry | undefined,
): Promise<void> {
  let params = initial;
  let entry = custom;
  for (;;) {
    const next = await requestHandoff(deps, params, entry !== undefined);
    if (next.action === "stop") return;
    if (next.action === "reopen" && entry !== undefined) {
      entry = await reopenBoxes(deps, entry, next.complaint);
      if (entry === undefined) return;
      params = customParams(entry);
    }
  }
}

async function reopenBoxes(
  deps: OncallCommandDeps,
  entry: CustomEntry,
  complaint: string,
): Promise<CustomEntry | undefined> {
  const withService = (since: string, until: string): CustomEntry => ({
    since,
    until,
    ...(entry.service !== undefined ? { service: entry.service } : {}),
  });
  if (reopenTarget(complaint) === "until") {
    const until = await askUntil(deps, entry.until, complaint);
    return until === undefined ? undefined : withService(entry.since, until);
  }
  const since = await askFrom(deps, entry.since, complaint);
  if (since === undefined) return undefined;
  const until = await askUntil(deps, entry.until);
  return until === undefined ? undefined : withService(since, until);
}

/** One end of a custom window. */
async function askTime(
  deps: OncallCommandDeps,
  box: { prompt: string; value: string; allowEmpty: boolean },
  complaint: string | undefined,
): Promise<string | undefined> {
  // The Gateway's reason also leads the prompt: an editor does not run
  // validateInput on a box's initial value, so on a real reopen the reason
  // stayed hidden until the user typed.
  const v = await deps.input({
    prompt: complaint === undefined ? box.prompt : `${complaint} — ${box.prompt}`,
    value: box.value,
    validateInput: (x) =>
      complaint !== undefined && x === box.value
        ? complaint
        : validateHandoffTime(x, { allowEmpty: box.allowEmpty }),
  });
  return v?.trim();
}

const askFrom = (deps: OncallCommandDeps, value: string, complaint?: string) =>
  askTime(deps, { prompt: FROM_PROMPT, value, allowEmpty: false }, complaint);

const askUntil = (deps: OncallCommandDeps, value: string, complaint?: string) =>
  askTime(deps, { prompt: UNTIL_PROMPT, value, allowEmpty: true }, complaint);

async function pickWindow(
  deps: OncallCommandDeps,
  includeService: boolean,
): Promise<HandoffChoice | undefined> {
  const picked = await deps.pick(handoffWindowItems({ includeService }), {
    placeHolder: "Handoff window",
  });
  return picked?.choice;
}

/** The window the user chose, and the service when they asked for one first. */
async function chooseWindow(
  deps: OncallCommandDeps,
): Promise<{ choice: HandoffChoice; service: string | undefined } | undefined> {
  const choice = await pickWindow(deps, true);
  if (choice === undefined) return undefined;
  if (choice.kind !== "service") return { choice, service: undefined };
  const s = await deps.input({
    prompt: SERVICE_PROMPT,
    value: deps.firstDeclaredService() ?? "",
    validateInput: validateHandoffService,
  });
  if (s === undefined) return undefined;
  const window = await pickWindow(deps, false);
  return window === undefined ? undefined : { choice: window, service: s.trim() };
}

async function showHandoff(deps: OncallCommandDeps): Promise<void> {
  // Before any pick: a latched or disconnected Gateway is told, not asked.
  if (readyClient(deps, ONCALL_HANDOFF_METHOD) === undefined) return;
  await send(deps, {}, undefined);
}

async function showHandoffFor(deps: OncallCommandDeps): Promise<void> {
  if (readyClient(deps, ONCALL_HANDOFF_METHOD) === undefined) return;
  const chosen = await chooseWindow(deps);
  if (chosen === undefined) return;
  const { choice, service } = chosen;
  if (choice.kind === "params") {
    const params = service !== undefined ? { ...choice.params, service } : choice.params;
    await send(deps, params, undefined);
    return;
  }
  if (choice.kind !== "custom") return;
  const since = await askFrom(deps, "");
  if (since === undefined) return;
  const until = await askUntil(deps, "");
  if (until === undefined) return;
  const entry = { since, until, ...(service !== undefined ? { service } : {}) };
  await send(deps, customParams(entry), entry);
}

export function createOncallCommands(deps: OncallCommandDeps): {
  showNow(): Promise<void>;
  showNowFor(arg?: unknown): Promise<void>;
  showHandoff(): Promise<void>;
  showHandoffFor(): Promise<void>;
} {
  return {
    showNow: () => showNow(deps),
    showNowFor: (arg?: unknown) => showNowFor(deps, arg),
    showHandoff: () => showHandoff(deps),
    showHandoffFor: () => showHandoffFor(deps),
  };
}
