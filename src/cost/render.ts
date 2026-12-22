import type {
  CostChangeContext,
  CostChangeDeploy,
  CostChangeOwner,
  CostWhyEmpty,
  CostWhyReport,
} from "@nimbus-dev/client";
import { hasLooseAddress, isEmailShaped, nameOr } from "../email-shaped.js";
import { inlineCode, mdLink, plainLine, proseLine, safeTitlePart } from "../markdown-text.js";
import { currenciesByAmount, formatAmount } from "./line.js";

// `Cost — <name>.md`: `cost.why` as the extension's own Markdown. Every string
// the Gateway sends is third-party text (deploy and pull-request titles, gaps,
// notes, attribution), escaped onto one line; a link is written only for a URL
// `safeUrl` accepts. No owner, author or attribution line that is an address is
// shown. Pure.

const NAME_HIDDEN = "someone (name not shown)";
const PERSON_LINE_HIDDEN = "a line naming a person is not shown";

export function costTitle(name: string): string {
  const part = safeTitlePart(name);
  return part === "" ? "Cost.md" : `Cost — ${part}.md`;
}

export function emptyCostMessage(name: string, r: CostWhyEmpty): string {
  return `Nimbus: no cost lines for ${plainLine(name, 64)} in the ${plainLine(r.range.label, 60)} or the period before.`;
}

const money = (amount: number, code: string): string => proseLine(formatAmount(amount, code), 60);
const signed = (amount: number, code: string): string =>
  `${amount > 0 ? "+" : ""}${money(amount, code)}`;
const cell = (s: string): string => proseLine(s, 120);
const day = (s: string): string => proseLine(s, 40);

function utc(ms: number): string {
  const d = new Date(ms);
  return Number.isFinite(d.getTime())
    ? `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`
    : "unknown time";
}

function windowText(w: CostWhyReport["range"]): string {
  return `${proseLine(w.label, 60)} (${day(w.fromDay)} to ${day(w.toDay)})`;
}

function changeText(changePct: number | null): string {
  if (changePct === null) return "new";
  const sign = changePct > 0 ? "+" : "";
  return `${sign}${changePct.toFixed(1)}%`;
}

function currencySection(r: CostWhyReport, code: string): string[] {
  const c = r.byCurrency[code];
  if (c === undefined) return [];
  const pct = changeText(c.changePct);
  const out = [
    `## ${proseLine(code, 20)}`,
    "",
    `${proseLine(code, 20)}: ${money(c.current, code)} now, ${money(c.previous, code)} before — ${signed(c.change, code)} (${pct})`,
  ];
  if (c.spikeDay !== null) out.push("", `Spike day: ${day(c.spikeDay)}`);
  const cov = r.coverage[code];
  if (cov !== undefined && (cov.current < cov.days || cov.previous < cov.days)) {
    out.push(
      "",
      `The comparison is partial: lines on ${cov.current} of ${cov.days} days now, ${cov.previous} of ${cov.days} before.`,
    );
  }
  if (c.movers.length > 0) {
    out.push(
      "",
      "What moved most:",
      "",
      "| Service | Part | Provider | Now | Before | Change |",
      "|---|---|---|---|---|---|",
    );
    for (const m of c.movers) {
      out.push(
        `| ${m.service === null ? "—" : cell(m.service)} | ${cell(m.part)} | ${cell(m.provider)} | ${money(m.current, code)} | ${money(m.previous, code)} | ${signed(m.change, code)} |`,
      );
    }
  }
  if (c.moversTruncated > 0) out.push("", `+${c.moversTruncated} more`);
  const un = r.unassigned[code];
  if (un !== undefined) {
    out.push(
      "",
      `Unassigned ${proseLine(code, 20)} (in no product or service): ${money(un.current, code)} now, ${money(un.previous, code)} before.`,
    );
  }
  return out;
}

function deployLine(d: CostChangeDeploy, safeUrl: (u: string) => string | undefined): string {
  const run = d.runId === null ? "the run" : `run ${proseLine(d.runId, 40)}`;
  const parts = [
    utc(d.startedAtMs),
    proseLine(d.environment, 40),
    proseLine(d.conclusion, 40),
    inlineCode(plainLine(d.sha.slice(0, 12), 12)),
    mdLink(run, d.url, safeUrl),
  ];
  if (d.nearSpike) parts.push("near the spike");
  let line = `- ${parts.join(" · ")}`;
  if (d.pr !== null) {
    const ref =
      d.pr.repo !== null && d.pr.number !== null
        ? `${proseLine(d.pr.repo, 100)}#${d.pr.number} `
        : "";
    const title = mdLink(`${ref}${proseLine(d.pr.title, 200)}`, d.pr.url, safeUrl);
    const author =
      d.pr.author === null ? "" : ` (${proseLine(nameOr(d.pr.author, NAME_HIDDEN), 80)})`;
    line += ` — ${title}${author}`;
  }
  return line;
}

const pct = (share: number): string => `${Math.round(share <= 1 ? share * 100 : share)}%`;

function ownersLine(owners: readonly CostChangeOwner[]): string {
  const shown: string[] = [];
  let hidden = 0;
  let hiddenShare = 0;
  for (const o of owners) {
    if (!o.resolved || nameOr(o.label, "") === "") {
      hidden += 1;
      hiddenShare += o.share;
    } else {
      shown.push(`${proseLine(o.label, 80)} (${pct(o.share)})`);
    }
  }
  if (hidden === 1) shown.push(`${NAME_HIDDEN} (${pct(hiddenShare)})`);
  if (hidden > 1) shown.push(`${hidden} people (names not shown) (${pct(hiddenShare)})`);
  return `Owners: ${shown.join(", ")}`;
}

function contextSection(
  c: CostChangeContext,
  safeUrl: (u: string) => string | undefined,
): string[] {
  const out = [`### ${inlineCode(plainLine(c.serviceId, 128))}`, ""];
  if (!c.configured) out.push("This service is not bound in nimbus.toml.", "");
  if (c.deploys.length > 0) {
    out.push("Deploys:", "", ...c.deploys.map((d) => deployLine(d, safeUrl)));
    if (c.deploysTruncated > 0) out.push(`- +${c.deploysTruncated} more deploys`);
    out.push("");
  }
  if (c.flags.length > 0) {
    out.push("Flag changes:", "");
    for (const f of c.flags) {
      const envs = f.environments.map((e) => proseLine(e, 40)).join(", ");
      const has = envs === "" ? "" : `; has environments: ${envs}`;
      out.push(
        `- ${inlineCode(plainLine(f.key, 128))} ${proseLine(f.name, 120)} (${proseLine(f.service, 40)}), changed ${utc(f.changedAtMs)}${has}`,
      );
    }
    if (c.flagsTruncated > 0) out.push(`- +${c.flagsTruncated} more flags`);
    out.push("");
  }
  if (c.owners.length > 0) out.push(ownersLine(c.owners), "");
  if (c.gaps.length > 0) out.push("Gaps:", "", ...c.gaps.map((g) => `- ${proseLine(g, 300)}`), "");
  return out;
}

function sourcesSection(r: CostWhyReport): string[] {
  const out: string[] = [];
  for (const f of r.freshness) {
    const bits = [
      f.lastDay === null ? "no line in the period" : `data up to ${day(f.lastDay)}`,
      ...(f.provisionalFrom === null ? [] : [`provisional from ${day(f.provisionalFrom)}`]),
    ];
    out.push(`- ${proseLine(f.source, 80)}: ${bits.join(", ")}`);
    if (f.gap !== undefined) out.push(`  - ${proseLine(f.gap, 300)}`);
    for (const u of f.unpriced ?? []) {
      out.push(`  - Not priced: ${u.quantity} ${proseLine(u.unit, 40)} on ${u.lines} lines`);
    }
    if (f.rateHint !== undefined) out.push(`  - ${proseLine(f.rateHint, 300)}`);
  }
  for (const x of r.excludedSources) {
    out.push(
      `- Excluded: ${proseLine(x.source, 80)} (${proseLine(x.provider, 40)}): ${proseLine(x.reason, 300)}`,
    );
  }
  return out.length === 0 ? [] : ["## Sources", "", ...out, ""];
}

function targetKind(kind: string): string {
  return kind === "product" || kind === "service" ? kind : proseLine(kind, 20);
}

export function renderCost(r: CostWhyReport, safeUrl: (u: string) => string | undefined): string {
  const kind = targetKind(r.target.kind);
  const out = [
    `Cost of ${kind} ${inlineCode(plainLine(r.target.name, 64))}: ${windowText(r.range)} compared with ${windowText(r.previous)}.`,
    "",
    "Built from the local index, without a model.",
    "",
  ];
  if (r.provisionalFrom !== null) {
    out.push(
      `The days from ${day(r.provisionalFrom)} are provisional: the provider may still restate them.`,
      "",
    );
  }
  const codes = currenciesByAmount(r.byCurrency);
  if (codes.length === 0) out.push("No line could be priced in either period.", "");
  for (const code of codes) out.push(...currencySection(r, code), "");
  if (r.context.length > 0) {
    out.push("## Around the change", "");
    for (const c of r.context) out.push(...contextSection(c, safeUrl));
  }
  const unread = r.services.length - r.context.length;
  if (unread > 0)
    out.push(`${unread} more ${unread === 1 ? "service was" : "services were"} not read.`, "");
  out.push(...sourcesSection(r));
  if (r.notes.length > 0)
    out.push("## Notes", "", ...r.notes.map((n) => `- ${proseLine(n, 500)}`), "");
  if (r.attribution.length > 0) {
    out.push(
      "## Who ran it",
      "",
      ...r.attribution.map(
        (a) =>
          `- ${isEmailShaped(a) || hasLooseAddress(a) ? PERSON_LINE_HIDDEN : proseLine(a, 300)}`,
      ),
      "",
    );
  }
  return `${out.join("\n").trimEnd()}\n`;
}
