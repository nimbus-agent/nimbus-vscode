import type { IncidentSummary, OncallParams } from "@nimbus-dev/client";
import type { EgressMeta } from "../egress/preflight.js";
import { incidentPickText } from "../incidents/list.js";
import { noCodicons, oneLine, plainLine } from "../markdown-text.js";
import type { QuickPickItemLike } from "../vscode-shim.js";
import { SELF_LOOKUP_OMISSION } from "./self-window.js";

// Pure: what the user picks for the on-call brief, and what the pre-flight
// gate's preview lists. No `vscode`.

export type OncallChoice =
  | { kind: "me" }
  | { kind: "incident"; incidentId: string; title: string }
  | { kind: "service" };

export type OncallTarget =
  | { kind: "me" }
  | { kind: "incident"; incidentId: string; title?: string }
  | { kind: "service"; service: string };

type IncidentList =
  | { ok: true; records: readonly IncidentSummary[] }
  | { ok: false; reason: string };

const SEPARATOR = -1;
const SERVICE_MAX = 64;

const ME_DETAIL =
  "The Gateway works out who you are: me_person_id under [user] in nimbus.toml, else git config user.email on its machine.";

function isPagerDuty(s: IncidentSummary): boolean {
  return (
    typeof s === "object" &&
    s !== null &&
    s.triggerService === "pagerduty" &&
    typeof s.triggerItemId === "string" &&
    s.triggerItemId !== ""
  );
}

export function targetForSummary(s: IncidentSummary): OncallTarget | undefined {
  if (!isPagerDuty(s)) return undefined;
  return { kind: "incident", incidentId: s.triggerItemId, title: s.title };
}

export function oncallPickItems(
  list: IncidentList,
  now: number,
): ReadonlyArray<QuickPickItemLike & { choice?: OncallChoice }> {
  const items: Array<QuickPickItemLike & { choice?: OncallChoice }> = [
    { label: "$(account) Incidents assigned to me", detail: ME_DETAIL, choice: { kind: "me" } },
  ];
  if (!list.ok) {
    items.push({
      label: `Open incidents could not be listed — ${noCodicons(plainLine(list.reason, 80))}`,
      kind: SEPARATOR,
    });
  } else {
    const target = list.records.filter(isPagerDuty);
    if (target.length === 0) {
      items.push({ label: "No open PagerDuty incidents in the index", kind: SEPARATOR });
    } else {
      items.push({ label: "Open PagerDuty incidents", kind: SEPARATOR });
      for (const s of target) {
        items.push({
          ...incidentPickText(s, now),
          choice: { kind: "incident", incidentId: s.triggerItemId, title: s.title },
        });
      }
    }
  }
  items.push({ label: "$(server) A service…", choice: { kind: "service" } });
  return items;
}

export function validateOncallService(v: string): string | undefined {
  const t = v.trim();
  if (oneLine(t) !== t) return "One line only.";
  if (t === "") return "Enter a service id.";
  if (t.length > SERVICE_MAX) return "At most 64 characters.";
  return undefined;
}

// The one place a service becomes what is sent and previewed. Callers validate
// first; a value that slips past them is a bug, not user input.
function normalisedService(v: string): string {
  const t = v.trim();
  if (t === "" || t.length > SERVICE_MAX || oneLine(t) !== t) {
    throw new Error("oncall: the service id was not validated");
  }
  return t;
}

export function oncallParams(t: OncallTarget): OncallParams {
  switch (t.kind) {
    case "me":
      return {};
    case "incident":
      return { incidentId: t.incidentId };
    case "service":
      return { service: normalisedService(t.service) };
  }
}

function incidentInput(id: string, title: string | undefined): string {
  const shown = title === undefined ? "" : plainLine(title, 80);
  const idText = plainLine(id, 200);
  return shown === "" ? `incident: ${idText}` : `incident: ${shown} (${idText})`;
}

export function oncallMeta(t: OncallTarget): EgressMeta {
  switch (t.kind) {
    case "me":
      return {
        action: "On-call brief",
        files: [],
        inputs: ["the incidents assigned to you"],
        omissions: [SELF_LOOKUP_OMISSION],
      };
    case "incident":
      return {
        action: "On-call brief",
        files: [],
        inputs: [incidentInput(t.incidentId, t.title)],
        omissions: [],
      };
    case "service":
      return {
        action: "On-call brief",
        files: [],
        inputs: [`service: ${plainLine(normalisedService(t.service), SERVICE_MAX)}`],
        omissions: [],
      };
  }
}
