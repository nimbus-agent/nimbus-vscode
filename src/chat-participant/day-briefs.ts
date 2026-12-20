import type { ExcellenceParams, OncallParams, StandupParams } from "@nimbus-dev/client";
import {
  type ExcellenceScope,
  excellenceMeta,
  excellenceParams,
  excellenceWindowItems,
  type WindowChoice,
} from "../briefs/excellence-input.js";
import {
  type OncallTarget,
  oncallMeta,
  oncallParams,
  validateOncallService,
} from "../briefs/oncall-input.js";
import { standupMeta, standupWindowItems } from "../briefs/self-window.js";
import type { EgressMeta } from "../egress/preflight.js";
import { isEmailShaped } from "../email-shaped.js";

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
