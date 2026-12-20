import type { OncallHandoffParams, OncallHandoffResult, ServiceView } from "@nimbus-dev/client";
import { jsonRpcErrorCode } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { errMsg } from "../logging.js";
import { noCodicons, oneLine, plainLine } from "../markdown-text.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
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

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const RETRY = "Retry";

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

const TYPE_A_NAME = "Type a name…";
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

function customParams(c: { since: string; until: string; service?: string }): OncallHandoffParams {
  return {
    since: c.since,
    ...(c.until !== "" ? { until: c.until } : {}),
    ...(c.service !== undefined ? { service: c.service } : {}),
  };
}

export function createOncallCommands(deps: OncallCommandDeps): {
  showNow(): Promise<void>;
  showNowFor(arg?: unknown): Promise<void>;
  showHandoff(): Promise<void>;
  showHandoffFor(): Promise<void>;
} {
  async function showNow(): Promise<void> {
    for (;;) {
      const r = await deps.readNow();
      switch (r.kind) {
        case "ok":
          await deps.open(ONCALL_NOW_TITLE, renderOncallNow(r.result, deps.now()));
          return;
        case "disconnected":
          void deps.info(NOT_CONNECTED);
          return;
        case "unsupported":
          void deps.warn(r.message || ONCALL_NOW_UNSUPPORTED);
          return;
        case "failed": {
          const msg = oneLine(r.message);
          if (r.code === -32602) {
            deps.log.warn(`oncall.now rejected the request: ${msg}`);
            void deps.error(msg);
            return;
          }
          const choice = await deps.warn(`Nimbus: could not read who is on call: ${msg}`, RETRY);
          if (choice !== RETRY) return;
        }
      }
    }
  }

  async function pickService(): Promise<string | undefined> {
    const catalog = await deps.services();
    const seen = new Set<string>();
    const items: Array<{ label: string; service?: string }> = [];
    for (const s of [...(catalog?.repo ?? []), ...(catalog?.all ?? [])]) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      items.push({ label: noCodicons(plainLine(s.id, 128)), service: s.id });
    }
    items.push({ label: TYPE_A_NAME });
    const picked = await deps.pick(items, { placeHolder: SERVICE_PICK });
    if (picked === undefined) return undefined;
    if (picked.service !== undefined) return picked.service;
    const typed = await deps.input({
      prompt: NAME_PROMPT,
      value: "",
      validateInput: validateHandoffService,
    });
    return typed?.trim();
  }

  async function showNowFor(arg?: unknown): Promise<void> {
    let service = serviceArg(arg);
    if (service === undefined) {
      const latched = deps.latch.get(ONCALL_NOW_METHOD);
      if (latched !== undefined) {
        void deps.warn(latched);
        return;
      }
      if (deps.client() === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      service = await pickService();
      if (service === undefined) return;
    }
    let retry = false;
    for (;;) {
      const r = await deps.readNowFor(service, retry ? { ignoreBackoff: true } : undefined);
      retry = false;
      switch (r.kind) {
        case "ok": {
          await deps.open(
            oncallForTitle(service),
            renderOncallNowFor(r.result, service, deps.now()),
          );
          if (r.result.status !== "no_match") return;
          const choice = await deps.info(
            `Nimbus: no rotation matched to ${plainLine(service, 60)}.`,
            CHOOSE_ANOTHER,
          );
          if (choice !== CHOOSE_ANOTHER) return;
          const next = await pickService();
          if (next === undefined) return;
          service = next;
          continue;
        }
        case "disconnected":
          void deps.info(NOT_CONNECTED);
          return;
        case "unsupported":
          void deps.warn(r.message || ONCALL_NOW_UNSUPPORTED);
          return;
        case "failed": {
          const msg = oneLine(r.message);
          if (r.code === -32602) {
            deps.log.warn(`oncall.now rejected "${plainLine(service, 60)}": ${msg}`);
            void deps.error(REJECTED);
            return;
          }
          const choice = await deps.warn(`Nimbus: could not read who is on call: ${msg}`, RETRY);
          if (choice !== RETRY) return;
          retry = true;
        }
      }
    }
  }

  function resolveHandoffClient() {
    const latched = deps.latch.get(ONCALL_HANDOFF_METHOD);
    if (latched !== undefined) {
      void deps.warn(latched);
      return undefined;
    }
    const client = deps.client();
    if (client === undefined) {
      void deps.info(NOT_CONNECTED);
      return undefined;
    }
    return client;
  }

  async function handleHandoffError(
    e: unknown,
    client: NonNullable<ReturnType<OncallCommandDeps["client"]>>,
    hasCustomEntry: boolean,
  ): Promise<{ action: "retry" } | { action: "reopen"; complaint: string } | { action: "stop" }> {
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

  /** Sends one handoff. `reopen` is set for a custom window: a -32602 asks again. */
  async function send(
    initial: OncallHandoffParams,
    custom: { since: string; until: string; service?: string } | undefined,
  ): Promise<void> {
    let params = initial;
    let entry = custom;
    let complaint: string | undefined;
    for (;;) {
      if (entry !== undefined && complaint !== undefined) {
        const reopened = await reopenBoxes(entry, complaint);
        if (reopened === undefined) return;
        entry = reopened;
        params = customParams(reopened);
        complaint = undefined;
      }
      const client = resolveHandoffClient();
      if (client === undefined) return;
      const sent = params;
      // Only the read sits in the try: a render or open failure is not a failed
      // read, and its Retry would re-send a request that already succeeded.
      let result: OncallHandoffResult;
      try {
        result = await deps.withProgress(HANDOFF_PROGRESS, () => client.oncallHandoff(sent));
      } catch (e) {
        const outcome = await handleHandoffError(e, client, entry !== undefined);
        if (outcome.action === "stop") return;
        if (outcome.action === "reopen") complaint = outcome.complaint;
        continue;
      }
      await deps.open(HANDOFF_TITLE, renderHandoff(result, sent, deps.now(), deps.safeUrl));
      return;
    }
  }

  async function reopenBoxes(
    entry: { since: string; until: string; service?: string },
    complaint: string,
  ): Promise<{ since: string; until: string; service?: string } | undefined> {
    const withService = (since: string, until: string) => ({
      since,
      until,
      ...(entry.service !== undefined ? { service: entry.service } : {}),
    });
    if (reopenTarget(complaint) === "until") {
      const until = await askUntil(entry.until, complaint);
      return until === undefined ? undefined : withService(entry.since, until);
    }
    const since = await askFrom(entry.since, complaint);
    if (since === undefined) return undefined;
    const until = await askUntil(entry.until);
    return until === undefined ? undefined : withService(since, until);
  }

  // The Gateway's reason also leads the prompt: an editor does not run
  // validateInput on a box's initial value, so on a real reopen the reason
  // stayed hidden until the user typed.
  const withComplaint = (prompt: string, complaint: string | undefined): string =>
    complaint === undefined ? prompt : `${complaint} — ${prompt}`;

  const askFrom = async (value: string, complaint?: string): Promise<string | undefined> => {
    const v = await deps.input({
      prompt: withComplaint(FROM_PROMPT, complaint),
      value,
      validateInput: (x) =>
        complaint !== undefined && x === value
          ? complaint
          : validateHandoffTime(x, { allowEmpty: false }),
    });
    return v?.trim();
  };

  const askUntil = async (value: string, complaint?: string): Promise<string | undefined> => {
    const v = await deps.input({
      prompt: withComplaint(UNTIL_PROMPT, complaint),
      value,
      validateInput: (x) =>
        complaint !== undefined && x === value
          ? complaint
          : validateHandoffTime(x, { allowEmpty: true }),
    });
    return v?.trim();
  };

  /** Before any pick: a latched or disconnected Gateway is told, not asked. */
  function unavailable(): boolean {
    const latched = deps.latch.get(ONCALL_HANDOFF_METHOD);
    if (latched !== undefined) {
      void deps.warn(latched);
      return true;
    }
    if (deps.client() === undefined) {
      void deps.info(NOT_CONNECTED);
      return true;
    }
    return false;
  }

  async function pickWindow(includeService: boolean): Promise<HandoffChoice | undefined> {
    const picked = await deps.pick(handoffWindowItems({ includeService }), {
      placeHolder: "Handoff window",
    });
    return picked?.choice;
  }

  async function showHandoff(): Promise<void> {
    if (unavailable()) return;
    await send({}, undefined);
  }

  async function showHandoffFor(): Promise<void> {
    if (unavailable()) return;
    let choice = await pickWindow(true);
    if (choice === undefined) return;
    let service: string | undefined;
    if (choice.kind === "service") {
      const s = await deps.input({
        prompt: SERVICE_PROMPT,
        value: deps.firstDeclaredService() ?? "",
        validateInput: validateHandoffService,
      });
      if (s === undefined) return;
      service = s.trim();
      choice = await pickWindow(false);
      if (choice === undefined) return;
    }
    if (choice.kind === "params") {
      await send(service !== undefined ? { ...choice.params, service } : choice.params, undefined);
      return;
    }
    if (choice.kind !== "custom") return;
    const since = await askFrom("");
    if (since === undefined) return;
    const until = await askUntil("");
    if (until === undefined) return;
    const entry = { since, until, ...(service !== undefined ? { service } : {}) };
    await send(customParams(entry), entry);
  }

  return { showNow, showNowFor, showHandoff, showHandoffFor };
}
