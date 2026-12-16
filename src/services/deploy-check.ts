import {
  type DeployPreflightResult,
  type DeployRisk,
  jsonRpcErrorCode,
  type ServiceView,
} from "@nimbus-dev/client";
import { errMsg } from "../logging.js";
import { escapeInline } from "../markdown-text.js";
import type { CacheDeps } from "./catalog-cache.js";

const DEPLOY_TTL_MS = 2 * 60_000;

export type DeployCheck =
  | { kind: "result"; result: DeployPreflightResult }
  | { kind: "not-configured" }
  | { kind: "not-declared" }
  | { kind: "failed"; message: string };

export interface DeployCheckCache {
  get(service: ServiceView, branch: string): Promise<DeployCheck>;
  invalidate(branch?: string): void;
  clear(): void;
}

/** A gateway refusal of the params (JSON-RPC -32602); never matched on message text. */
export function isInvalidParams(e: unknown): boolean {
  return jsonRpcErrorCode(e) === -32602;
}

type Entry = { check: DeployCheck; at: number; branch: string };

export function createDeployCheckCache(deps: CacheDeps): DeployCheckCache {
  const done = new Map<string, Entry>();
  const inflight = new Map<string, Promise<DeployCheck>>();
  let epoch = 0;
  const keyOf = (service: string, branch: string): string => JSON.stringify([service, branch]);

  const run = async (key: string, service: string, branch: string): Promise<DeployCheck> => {
    const client = deps.client();
    if (client === undefined) return { kind: "failed", message: "Gateway not connected" };
    const mine = epoch;
    try {
      const result = await client.deployPreflight({ service, targetRef: branch });
      const check: DeployCheck = { kind: "result", result };
      if (mine === epoch) done.set(key, { check, at: deps.now(), branch });
      return check;
    } catch (e) {
      if (isInvalidParams(e)) {
        const check: DeployCheck = { kind: "not-configured" };
        if (mine === epoch) done.set(key, { check, at: deps.now(), branch });
        return check;
      }
      deps.log.debug(`deploy check failed for ${service}: ${errMsg(e)}`);
      return { kind: "failed", message: errMsg(e) };
    }
  };

  return {
    get: async (service, branch) => {
      if (!service.declared) return { kind: "not-declared" };
      const key = keyOf(service.id, branch);
      const hit = done.get(key);
      if (hit !== undefined && deps.now() - hit.at < DEPLOY_TTL_MS) return hit.check;
      const pending = inflight.get(key);
      if (pending !== undefined) return await pending;
      const p = run(key, service.id, branch);
      inflight.set(key, p);
      // Cleanup hangs off the stored promise itself, so no early-return path in
      // `run` can leave a settled promise behind. `run` never rejects.
      const mine = epoch;
      void p.then(() => {
        if (mine === epoch && inflight.get(key) === p) inflight.delete(key);
      });
      return await p;
    },
    invalidate: (branch) => {
      for (const [k, v] of done) {
        if (branch === undefined || v.branch === branch) done.delete(k);
      }
    },
    clear: () => {
      epoch++;
      done.clear();
      inflight.clear();
    },
  };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One line for a tooltip or row; undefined when there is nothing to say. */
export function deployVerdictLine(c: DeployCheck): string | undefined {
  switch (c.kind) {
    case "not-declared":
      return undefined;
    case "not-configured":
      return "Deploy check: not configured for this service";
    case "failed":
      return "Deploy check: couldn't run";
    case "result":
      break;
  }
  const { verdict, checks, risk } = c.result;
  const parts: string[] = [];
  if (checks.active_p1_incidents.count > 0) {
    parts.push(plural(checks.active_p1_incidents.count, "open P1 incident", "open P1 incidents"));
  }
  if (checks.failing_ci_runs.count > 0) {
    parts.push(plural(checks.failing_ci_runs.count, "failing CI run", "failing CI runs"));
  }
  if (checks.merge_conflicts.count > 0) {
    parts.push(plural(checks.merge_conflicts.count, "merge conflict", "merge conflicts"));
  }
  if (checks.active_p1_incidents.gap !== null) parts.push("could not check incidents");
  if (checks.failing_ci_runs.gap !== null) parts.push("could not check CI");
  if (checks.merge_conflicts.gap !== null) parts.push("could not check merge conflicts");
  const escalated = risk?.verdict_escalated === true;
  if (escalated && risk !== undefined) parts.push(`deploy risk ${risk.level} (escalated)`);
  const advisory =
    !escalated && (risk?.level === "elevated" || risk?.level === "high")
      ? ` · advisory risk ${risk.level}`
      : "";
  if (parts.length === 0) {
    return `${verdict === "ok" ? "Deploy check: ok" : "Deploy check: warn"}${advisory}`;
  }
  return `Deploy check: ${verdict} — ${parts.join(" · ")}${advisory}`;
}

const FACTOR_LABELS: Record<string, string> = {
  system_state: "System state",
  change_velocity: "Change velocity",
  oncall_coverage: "On-call coverage",
  time_of_week: "Time of week",
};

/** The risk section of the check document; every Gateway string is escaped. */
export function deployRiskMarkdown(risk: DeployRisk | undefined): string {
  if (risk === undefined) return "\n## Deploy risk\n\nThis Gateway does not report deploy risk.\n";
  const heading = risk.verdict_escalated
    ? "Deploy risk — raised the verdict to warn"
    : "Deploy risk — advisory";
  const failAt =
    risk.fail_at === null
      ? "Risk never changes the verdict here."
      : `The verdict changes at: ${escapeInline(risk.fail_at)} ([preflight.risk] fail_at).`;
  const factors = risk.factors.map((f) => {
    const label = Object.hasOwn(FACTOR_LABELS, f.id) ? FACTOR_LABELS[f.id] : escapeInline(f.id);
    const level = f.known ? escapeInline(f.level) : "couldn't tell";
    return `- ${label}: ${level} — ${escapeInline(f.evidence)}`;
  });
  return (
    `\n## ${heading}\n\nLevel: ${escapeInline(risk.level)}. ${escapeInline(risk.why)}\n\n${failAt}\n` +
    (factors.length === 0 ? "" : `\n${factors.join("\n")}\n`)
  );
}

function finding(
  title: string,
  url: string | null,
  safeUrl: (u: string) => string | undefined,
): string {
  const text = escapeInline(title);
  const safe = url === null ? undefined : safeUrl(url);
  return safe === undefined ? `- ${text}` : `- [${text}](${safe.replaceAll(")", "%29")})`;
}

/** Untrusted-safe Markdown for the full check; every title is escaped, links only via `safeUrl`. */
export function deployCheckMarkdown(
  service: string,
  branch: string,
  c: DeployCheck,
  safeUrl: (u: string) => string | undefined,
): string {
  const head = `# Deploy check: ${escapeInline(service)} → ${escapeInline(branch)}\n\n`;
  // The shared line is also a plain panel label, so it is escaped here, where it becomes Markdown.
  const verdict = deployVerdictLine(c);
  const line = verdict === undefined ? undefined : escapeInline(verdict);
  if (c.kind !== "result") return `${head}${line ?? "Not applicable."}\n`;
  const { checks } = c.result;
  const section = (name: string, items: string[]): string =>
    items.length === 0 ? "" : `\n## ${name}\n\n${items.join("\n")}\n`;
  return (
    `${head}${line ?? ""}\n` +
    section(
      "Open P1 incidents",
      checks.active_p1_incidents.findings.map((f) => finding(f.title, f.url, safeUrl)),
    ) +
    section(
      "Failing CI runs",
      checks.failing_ci_runs.findings.map((f) => finding(f.title, f.url, safeUrl)),
    ) +
    section(
      "Merge conflicts",
      checks.merge_conflicts.findings.map((f) => finding(f.title, f.url, safeUrl)),
    ) +
    deployRiskMarkdown(c.result.risk)
  );
}
