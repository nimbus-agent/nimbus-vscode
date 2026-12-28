import {
  AgentTimeoutError,
  type ExcellenceParams,
  jsonRpcErrorCode,
  type OncallParams,
  type StandupParams,
} from "@nimbus-dev/client";
import { briefSpec } from "../briefs/catalog.js";
import {
  type ExcellenceScope,
  excellenceMeta,
  excellenceParams,
  excellenceWindowItems,
  type WindowChoice,
} from "../briefs/excellence-input.js";
import {
  ONCALL_AGENT_UNSUPPORTED,
  ONCALL_LATCH_METHOD,
  ONCALL_TIMEOUT_MESSAGE,
  oncallRefusal,
} from "../briefs/oncall-command.js";
import {
  type OncallTarget,
  oncallMeta,
  oncallParams,
  validateOncallService,
} from "../briefs/oncall-input.js";
import { renderExcellence } from "../briefs/render-excellence.js";
import { renderOncall } from "../briefs/render-oncall.js";
import { renderStandup } from "../briefs/render-standup.js";
import { standupMeta, standupWindowItems } from "../briefs/self-window.js";
import {
  EXCELLENCE_METHOD,
  EXCELLENCE_UNSUPPORTED,
  NOT_DECLARED,
  STANDUP_IDENTITY_TOKEN,
  STANDUP_IDENTITY_UNRESOLVED,
  STANDUP_METHOD,
  STANDUP_UNSUPPORTED,
} from "../briefs/team-day-commands.js";
import type { EgressMeta } from "../egress/preflight.js";
import { isEmailShaped } from "../email-shaped.js";
import { errMsg, type Logger } from "../logging.js";
import { oneLine, proseLine, stripControls } from "../markdown-text.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import type {
  CancellationLike,
  ChatResponseSink,
  ParticipantClientLike,
  ParticipantRequest,
} from "./participant-types.js";

// Pure: the arguments of `/oncall`, `/standup` and `/excellence` in the
// `@nimbus` participant, turned into the same params and preview metadata the
// palette builds. A rejected argument is answered with the usage line alone:
// the input is never echoed back.

export type Parsed<T> = { ok: true; params: T; meta: EgressMeta } | { ok: false; usage: string };

export const ONCALL_USAGE =
  "Usage: `/oncall` for the incidents assigned to you, `/oncall <service>` (or `/oncall service <service>`), or `/oncall incident <index item id>`, such as `pagerduty:Q1ABC`.";
export const STANDUP_USAGE =
  "Usage: `/standup`, or `/standup 24h`, `/standup 3d` or `/standup 7d`.";
export const EXCELLENCE_USAGE =
  "Usage: `/excellence` for every declared service, `/excellence service <service>` or `/excellence team <team name>`, each optionally ending in `7d`, `30d` or `90d`.";

const INCIDENT_MAX = 256;
const TEAM_MAX = 256;
// Line breaks, control and format characters (zero-width, bidi), line and paragraph separators.
const NOT_ONE_LINE = /[\r\n\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** The argument's words, or undefined when it is not one plain line. */
function words(arg: string): string[] | undefined {
  if (NOT_ONE_LINE.test(arg)) return undefined;
  return arg.split(" ").filter((w) => w !== "");
}

function usage<T>(text: string): Parsed<T> {
  return { ok: false, usage: text };
}

function oncall(t: OncallTarget): Parsed<OncallParams> {
  return { ok: true, params: oncallParams(t), meta: oncallMeta(t) };
}

export function parseOncall(arg: string): Parsed<OncallParams> {
  const w = words(arg);
  if (w === undefined) return usage(ONCALL_USAGE);
  const [first, second, ...rest] = w;
  if (first === undefined) return oncall({ kind: "me" });
  if (first === "incident") {
    if (second === undefined || rest.length > 0 || second.length > INCIDENT_MAX) {
      return usage(ONCALL_USAGE);
    }
    return oncall({ kind: "incident", incidentId: second });
  }
  let service: string | undefined;
  if (first === "service") service = rest.length === 0 ? second : undefined;
  else service = second === undefined ? first : undefined;
  if (service === undefined || validateOncallService(service) !== undefined) {
    return usage(ONCALL_USAGE);
  }
  return oncall({ kind: "service", service });
}

const STANDUP_WINDOWS: Readonly<Record<string, number | undefined>> = {
  "24h": undefined,
  "3d": 259_200_000,
  "7d": 604_800_000,
};

export function parseStandup(arg: string): Parsed<StandupParams> {
  const w = words(arg);
  if (w === undefined || w.length > 1) return usage(STANDUP_USAGE);
  const token = (w[0] ?? "24h").toLowerCase();
  if (!(token in STANDUP_WINDOWS)) return usage(STANDUP_USAGE);
  const sinceMs = STANDUP_WINDOWS[token];
  const item = standupWindowItems().find((i) => i.params.sinceMs === sinceMs);
  if (item === undefined) return usage(STANDUP_USAGE);
  return { ok: true, params: { ...item.params }, meta: standupMeta(item) };
}

const EXCELLENCE_WINDOWS: Readonly<Record<string, number | undefined>> = {
  "7d": 7,
  "30d": undefined,
  "90d": 90,
};

function excellenceWindow(token: string | undefined): WindowChoice | undefined {
  if (token === undefined) return undefined;
  const key = token.toLowerCase();
  if (!(key in EXCELLENCE_WINDOWS)) return undefined;
  const days = EXCELLENCE_WINDOWS[key];
  return excellenceWindowItems().find((i) => i.windowDays === days);
}

function excellence(scope: ExcellenceScope, w: WindowChoice): Parsed<ExcellenceParams> {
  return { ok: true, params: excellenceParams(scope, w), meta: excellenceMeta(scope, w) };
}

export function parseExcellence(arg: string): Parsed<ExcellenceParams> {
  const all = words(arg);
  const fallback = excellenceWindowItems().find((i) => i.windowDays === undefined);
  if (all === undefined || fallback === undefined) return usage(EXCELLENCE_USAGE);
  const [keyword, ...values] = all;
  if (keyword === undefined) return excellence({ kind: "all" }, fallback);
  if (keyword !== "service" && keyword !== "team") {
    const only = all.length === 1 ? excellenceWindow(keyword) : undefined;
    return only === undefined ? usage(EXCELLENCE_USAGE) : excellence({ kind: "all" }, only);
  }
  return scopedExcellence(keyword, values, fallback);
}

function scopedExcellence(
  keyword: "service" | "team",
  values: readonly string[],
  fallback: WindowChoice,
): Parsed<ExcellenceParams> {
  // A trailing window token counts as the window only when a value is left
  // before it: `team 30d` names a team called 30d.
  const trailing = values.length > 1 ? excellenceWindow(values.at(-1)) : undefined;
  const value = trailing === undefined ? values : values.slice(0, -1);
  const w = trailing ?? fallback;
  if (keyword === "service") {
    const service = value.length === 1 ? value[0] : undefined;
    if (service === undefined || validateOncallService(service) !== undefined) {
      return usage(EXCELLENCE_USAGE);
    }
    return excellence({ kind: "service", service }, w);
  }
  const team = value.join(" ");
  if (team === "" || team.length > TEAM_MAX || isEmailShaped(team)) return usage(EXCELLENCE_USAGE);
  return excellence({ kind: "team", team }, w);
}

// ---------------------------------------------------------------------------
// The runner: one chat turn of `/oncall`, `/standup` or `/excellence`.
//
// Recorded, not prompted (the participant's rule, through
// `gateRawParticipantBriefs`). The briefs take no cancel signal, so a turn the
// user stops is abandoned rather than cancelled: once stopped, nothing more is
// printed, and a late answer or failure is dropped.

export interface DayBriefDeps {
  latch: UnsupportedLatch;
  now(): number;
  safeUrl(u: string): string | undefined;
  log: Logger;
}

type DayId = "oncall" | "standup" | "excellence";

const DAY: Record<DayId, { method: string; unsupported: string; progress: string; label: string }> =
  {
    oncall: {
      method: ONCALL_LATCH_METHOD,
      unsupported: ONCALL_AGENT_UNSUPPORTED,
      progress: "Building the on-call brief…",
      label: "The on-call brief",
    },
    standup: {
      method: STANDUP_METHOD,
      unsupported: STANDUP_UNSUPPORTED,
      progress: "Building your standup…",
      label: briefSpec("standup").label,
    },
    excellence: {
      method: EXCELLENCE_METHOD,
      unsupported: EXCELLENCE_UNSUPPORTED,
      progress: "Measuring your services…",
      label: briefSpec("excellence").label,
    },
  };

const ARGUMENT_REFUSED = "Nimbus could not use that argument.";
const EXCELLENCE_COMMAND = "nimbus.brief.excellence";
const FAILURE_MAX = 80;

export function isDayBrief(command: string | undefined): command is DayId {
  return command === "oncall" || command === "standup" || command === "excellence";
}

/** A rendered answer, or a function that sends the call and renders it. */
type Prepared =
  | { ok: false; usage: string }
  | { ok: true; params: unknown; send: () => Promise<string> };

function prepare(
  id: DayId,
  arg: string,
  client: ParticipantClientLike,
  deps: DayBriefDeps,
): Prepared {
  const logNotes = (redacted: readonly string[]): void => {
    for (const note of redacted) {
      deps.log.info(`${DAY[id].method} note withheld from the chat: ${oneLine(note)}`);
    }
  };
  switch (id) {
    case "oncall": {
      const p = parseOncall(arg);
      if (!p.ok) return p;
      return {
        ok: true,
        params: p.params,
        send: async () =>
          renderOncall(await client.briefs.oncall(p.params, p.meta), deps.now(), deps.safeUrl),
      };
    }
    case "standup": {
      const p = parseStandup(arg);
      if (!p.ok) return p;
      return {
        ok: true,
        params: p.params,
        send: async () => {
          const r = renderStandup(
            await client.briefs.standup(p.params, p.meta),
            deps.now(),
            deps.safeUrl,
          );
          logNotes(r.redacted);
          return r.markdown;
        },
      };
    }
    case "excellence": {
      const p = parseExcellence(arg);
      if (!p.ok) return p;
      return {
        ok: true,
        params: p.params,
        send: async () => {
          const r = renderExcellence(await client.briefs.excellence(p.params, p.meta));
          logNotes(r.redacted);
          return r.markdown;
        },
      };
    }
  }
}

/** Resolves when the call settles or the turn is cancelled, whichever is first. */
async function untilCancelled<T>(
  work: Promise<T>,
  cancel: CancellationLike,
): Promise<{ done: true; value: T } | { done: true; error: unknown } | { done: false }> {
  let sub: { dispose(): void } | undefined;
  const stopped = new Promise<{ done: false }>((resolve) => {
    sub = cancel.onCancelled(() => resolve({ done: false }));
  });
  // A late rejection after a cancel must not surface as unhandled.
  const settled = work.then(
    (value) => ({ done: true as const, value }),
    (error: unknown) => ({ done: true as const, error }),
  );
  try {
    return await Promise.race([settled, stopped]);
  } finally {
    sub?.dispose();
  }
}

type Failure = { text: string; button?: { title: string; command: string } };

const ONCALL_IDENTITY_TOKEN = "ERR_ONCALL_IDENTITY_UNRESOLVED";
// The palette's sentence offers its picker; chat has the commands instead.
const ONCALL_IDENTITY_IN_CHAT =
  'Nimbus could not tell which indexed person you are, so it cannot find the incidents assigned to you. Set me_person_id under [user] in nimbus.toml ("nimbus people list" shows yours), or ask for one with `/oncall <service>` or `/oncall incident <index item id>`.';

/** The Gateway's answer to the request itself; undefined when the failure was not one. */
function refusalText(
  id: DayId,
  e: unknown,
  params: unknown,
  deps: DayBriefDeps,
): Failure | undefined {
  const info = DAY[id];
  const token = rpcErrorToken(e);
  if (id === "oncall") {
    const refusal = oncallRefusal(token, params as OncallParams);
    if (refusal !== undefined) {
      deps.log.info(`${info.method} refused: ${oneLine(errMsg(e))}`);
      return { text: token === ONCALL_IDENTITY_TOKEN ? ONCALL_IDENTITY_IN_CHAT : refusal.message };
    }
  }
  if (id === "standup" && token === STANDUP_IDENTITY_TOKEN) {
    deps.log.info(`${info.method} refused: ${oneLine(errMsg(e))}`);
    return { text: STANDUP_IDENTITY_UNRESOLVED };
  }
  if (jsonRpcErrorCode(e) !== -32602) return undefined;
  deps.log.info(`${info.method} rejected the request: ${oneLine(errMsg(e))}`);
  const service = (params as ExcellenceParams).service;
  if (id === "excellence" && service !== undefined && errMsg(e).includes(NOT_DECLARED)) {
    return {
      text: `${proseLine(service, 64)} is not declared in the Gateway's config, so Nimbus cannot measure it. Choose another service:`,
      button: { title: briefSpec("excellence").label, command: EXCELLENCE_COMMAND },
    };
  }
  return { text: ARGUMENT_REFUSED };
}

/** What chat says for a failure, and the button that follows it, if any. */
function failureText(id: DayId, e: unknown, params: unknown, deps: DayBriefDeps): Failure {
  const info = DAY[id];
  if (isMethodNotFound(e)) {
    deps.log.info(`${info.method} is not on this Gateway; latched`);
    deps.latch.set(info.method, info.unsupported);
    return { text: info.unsupported };
  }
  const refused = refusalText(id, e, params, deps);
  if (refused !== undefined) return refused;
  if (e instanceof AgentTimeoutError) {
    deps.log.warn(`${info.method} timed out`);
    return {
      text:
        id === "oncall" ? ONCALL_TIMEOUT_MESSAGE : `${info.label} did not answer within 2 minutes.`,
    };
  }
  deps.log.warn(`${info.method} failed: ${oneLine(errMsg(e))}`);
  return { text: `Nimbus could not build that brief: ${proseLine(errMsg(e), FAILURE_MAX)}` };
}

/** One turn. True only when a call was sent and the turn was not cancelled. */
export async function runDayBrief(
  client: ParticipantClientLike,
  req: ParticipantRequest,
  sink: ChatResponseSink,
  deps: DayBriefDeps,
  cancel: CancellationLike,
): Promise<boolean> {
  const id = req.command;
  if (!isDayBrief(id) || cancel.isCancelled) return false;
  const prepared = prepare(id, req.prompt.trim(), client, deps);
  if (!prepared.ok) {
    sink.markdown(prepared.usage);
    return false;
  }
  const latched = deps.latch.get(DAY[id].method);
  if (latched !== undefined) {
    sink.markdown(latched);
    return false;
  }
  sink.progress(DAY[id].progress);
  const result = await untilCancelled(prepared.send(), cancel);
  if (!result.done || cancel.isCancelled) return false;
  if ("value" in result) sink.markdown(stripControls(result.value));
  else {
    // The sentence first, then the button it introduces.
    const f = failureText(id, result.error, prepared.params, deps);
    sink.markdown(f.text);
    if (f.button !== undefined) sink.button(f.button.title, f.button.command);
  }
  return true;
}
