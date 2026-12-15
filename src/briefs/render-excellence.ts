import type { ExcellenceBrief } from "@nimbus-dev/client";
import { isEmailShaped } from "../email-shaped.js";
import { inlineCode, oneLine, plainLine, proseLine } from "../markdown-text.js";
import {
  clampGaps,
  gapNotes,
  gapsFooter,
  type RenderedBrief,
  withoutFlagAdvice,
} from "./render.js";

// `Nimbus — How are our services doing?.md`, from the structured `ExcellenceBrief`. Pure. Every
// lane is measured or says why it was not; a missing or non-numeric count is unknown,
// never zero. No e-mail address is shown, and every field is guarded, so an odd Gateway
// shape degrades to less text rather than a throw.

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const count = (v: unknown): string => {
  const n = num(v);
  return n === null ? "unknown" : String(n);
};
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "") : [];

/** An id, service or key as inline code, clamped; a blank one is absent. */
function code(v: unknown): string {
  if (typeof v !== "string" || v.trim() === "") return "";
  return inlineCode(plainLine(v, 200));
}
const codes = (v: unknown): string => strings(v).map(code).join(", ");
const kindText = (v: unknown): string => {
  const k = prose(v, 200);
  return k === "" ? "unknown" : k;
};
const inParens = (s: string): string => (s === "" ? "" : ` (${s})`);
const prose = (v: unknown, max = 500): string => (typeof v === "string" ? proseLine(v, max) : "");

const NOT_MEASURED = "Could not be measured — the Gateway sent no result for this part.";
const NO_DORA = "No service in scope was active in this window, so DORA was not measured for any.";
const DORA_SCOPE =
  "Without a single service in scope, the Gateway measures only the most active services, at most three.";

function scopeLines(query: Rec): string[] {
  const service = code(query.service);
  const team = code(query.team);
  let scope = "All declared services";
  if (service !== "") scope = `Service ${service}`;
  else if (team !== "") scope = `Team ${team}`;
  const days = num(query.windowDays);
  const window = days === null ? "" : `, the last ${days} days`;
  return [
    `${scope}${window}.`,
    "",
    "Each part is measured, or says why it could not be — never a zero for unknown.",
    "",
  ];
}

function owners(v: unknown): string {
  const named: string[] = [];
  let addresses = 0;
  for (const o of list(v)) {
    if (typeof o.value !== "string" || o.value.trim() === "") continue;
    const text = oneLine(o.value);
    if (isEmailShaped(o.value) || isEmailShaped(text)) {
      addresses += 1;
      continue;
    }
    const source = prose(o.source, 200);
    const name = proseLine(text, 200);
    named.push(source === "" ? name : `${name} (${source})`);
  }
  const parts = [...named];
  if (addresses > 0) {
    const noun = addresses === 1 ? "owner" : "owners";
    const lead = named.length > 0 ? "and " : "";
    parts.push(`${lead}${addresses} ${noun} listed by e-mail address`);
  }
  return parts.length === 0 ? "no owner recorded" : parts.join(", ");
}

function servicesSection(brief: Rec, query: Rec): string[] {
  const out = ["## Services", ""];
  const rows = list(brief.services).filter((s) => code(s.id) !== "");
  if (rows.length === 0) {
    const team = code(query.team);
    const none =
      team === "" ? "No service is in scope." : `No service in the catalog is owned by ${team}.`;
    return [...out, none, ""];
  }
  for (const s of rows) {
    const kind = s.declared === true ? "declared" : "from the catalog only";
    out.push(`- ${code(s.id)} — ${kind}; ${owners(s.owners)}`);
  }
  return [...out, ""];
}

function changeRow(r: Rec): string {
  const id = code(r.id);
  if (id === "") return "";
  if (r.kind === "active") {
    const prs =
      num(r.prs) === null
        ? `pull requests unknown${inParens(prose(r.prGap))}`
        : `${count(r.prs)} merged pull requests`;
    const deploys =
      num(r.deploys) === null
        ? `deploys unknown${inParens(prose(r.deployGap))}`
        : `${count(r.deploys)} deploys`;
    return `- ${id} — ${prs}, ${deploys}`;
  }
  if (r.kind === "quiet") return `- ${id} — no merged pull request or deploy recorded`;
  if (r.kind === "not_measurable") {
    const gaps = strings(r.gaps).map((g) => proseLine(g, 500));
    const reason = gaps.length === 0 ? "no reason given" : gaps.join("; ");
    return `- ${id} — cannot be measured: ${reason}`;
  }
  return `- ${id} — ${kindText(r.kind)}`;
}

function doraLines(value: unknown, scoped: boolean): string[] {
  if (!Array.isArray(value)) return [NOT_MEASURED];
  const services = list(value).filter((s) => code(s.id) !== "");
  if (services.length === 0) return [NO_DORA];
  const out: string[] = scoped ? [] : [DORA_SCOPE, ""];
  for (const s of services) {
    const id = code(s.id);
    const metrics = list(s.metrics);
    if (metrics.length === 0) {
      out.push(`- ${id} — no metrics`);
      continue;
    }
    out.push(`- ${id}`);
    for (const m of metrics) {
      const name = prose(m.name, 200);
      const v = num(m.value);
      if (v === null) out.push(`  - ${name}: unknown${inParens(prose(m.gap))}`);
      else out.push(`  - ${name}: ${v} ${prose(m.unit, 200)}`.trimEnd());
    }
  }
  return out;
}

function flagLines(v: unknown): string[] {
  if (!isRec(v)) return [NOT_MEASURED];
  if (v.kind === "unbound") return ["No service in scope binds feature flags."];
  if (v.kind !== "counts") return [NOT_MEASURED];
  const counts = [
    `${count(v.stale)} stale`,
    `${count(v.fresh)} fresh`,
    `${count(v.notJudged)} not judged`,
    `${count(v.archived)} archived`,
    `${count(v.notApplicable)} not applicable`,
  ];
  const out = [counts.join(" · ")];
  const stale = codes(strings(v.staleKeys).slice(0, 10));
  if (stale !== "") out.push(`Stale, oldest change first: ${stale}`);
  const unsynced = codes(v.unsynced);
  if (unsynced !== "") out.push(`Not synced yet: ${unsynced}`);
  const zero = codes(v.zeroRows);
  if (zero !== "") out.push(`Synced but matching no flags: ${zero}`);
  for (const line of strings(v.emptyBindings)) out.push(proseLine(line, 500));
  const unbound = codes(v.unboundServices);
  if (unbound !== "") out.push(`Binding no flags: ${unbound}`);
  return out.flatMap((l, i) => (i === 0 ? [l] : ["", l]));
}

/** ` (not synced: …)` for a row's unsynced sources, or nothing. */
function unsyncedSuffix(r: Rec): string {
  const unsynced = codes(r.unsynced);
  return unsynced === "" ? "" : ` (not synced: ${unsynced})`;
}

/** How many open incidents have an unknown status: a missing count is not zero. */
function unknownStatusPart(unknown: number | null): string {
  if (unknown === null) return " (unknown-status count not available)";
  return unknown > 0 ? `, ${unknown} with unknown status` : "";
}

/** A `count` row's open count and its unknown-status part. */
function incidentCount(r: Rec): string {
  const n = num(r.open);
  let open = "unknown open";
  if (n !== null) open = r.capped === true ? `at least ${n} open` : `${n} open`;
  return `${open}${unknownStatusPart(num(r.unknown))}`;
}

function incidentRow(r: Rec): string {
  const id = code(r.id);
  if (id === "") return "";
  if (r.kind === "count") return `- ${id} — ${incidentCount(r)}${unsyncedSuffix(r)}`;
  if (r.kind === "no_bindings") return `- ${id} — no incident source bound`;
  if (r.kind === "no_data") {
    return `- ${id} — no incident record yet — unknown, not zero${unsyncedSuffix(r)}`;
  }
  if (r.kind === "unsynced") {
    return `- ${id} — every bound source is unsynced${inParens(codes(r.sources))}, so no count is honest`;
  }
  return `- ${id} — ${kindText(r.kind)}`;
}

/** One lane: its heading and body, or why it could not be measured and nothing else. */
function lane(heading: string, v: unknown, body: (value: unknown) => string[]): string[] {
  const out = [`## ${heading}`, ""];
  if (!isRec(v)) return [...out, NOT_MEASURED, ""];
  if (v.ok === false) {
    const reason = prose(v.reason);
    return [...out, `Could not be measured: ${reason === "" ? "no reason given" : reason}.`, ""];
  }
  if (v.ok !== true) return [...out, NOT_MEASURED, ""];
  return [...out, ...body(v.value), ""];
}

function changeLines(value: unknown): string[] {
  if (!isRec(value)) return [NOT_MEASURED];
  const rows = list(value.rows)
    .map(changeRow)
    .filter((l) => l !== "");
  const out = rows.length > 0 ? rows : ["No declared service in scope was measured."];
  const top = codes(value.top);
  if (top !== "") out.push("", `Most active: ${top}`);
  return out;
}

function incidentLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [NOT_MEASURED];
  const rows = list(value)
    .map(incidentRow)
    .filter((l) => l !== "");
  return rows.length > 0 ? rows : ["No declared service in scope was measured."];
}

export function renderExcellence(b: ExcellenceBrief): RenderedBrief {
  const brief = (isRec(b) ? b : {}) as Rec;
  const query = isRec(brief.query) ? brief.query : {};
  const scoped = code(query.service) !== "";
  const out = [
    ...scopeLines(query),
    ...servicesSection(brief, query),
    ...lane("Recent change", brief.change, changeLines),
    ...lane("DORA", brief.dora, (v) => doraLines(v, scoped)),
    ...lane("Feature flags", brief.flags, flagLines),
    ...lane("Open incidents", brief.incidents, incidentLines),
  ];
  const flagged = withoutFlagAdvice(gapNotes(brief.gaps));
  const footer = gapsFooter({ gaps: clampGaps(flagged.gaps) });
  return {
    markdown: `${out.join("\n").trimEnd()}${footer}\n`,
    redacted: flagged.redacted.map((x) => plainLine(x, 500)),
  };
}
