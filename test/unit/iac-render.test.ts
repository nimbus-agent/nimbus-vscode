import type { IacDriftFinding } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { iacRowLabel, isCopyableWorkdir, renderIacDrift } from "../../src/iac/render.js";
import { formatRelativeTime } from "../../src/sidebar/relative-time.js";

const NOW = 10_000_000;
const AT = NOW - 3 * 3_600_000;
const age = formatRelativeTime(NOW, AT);
const mk = (o: Partial<IacDriftFinding>): IacDriftFinding => ({
  workdir: "/srv/infra",
  checkedAt: AT,
  startedBy: "schedule",
  status: "clean",
  driftCount: 0,
  plannedChanges: null,
  lines: [],
  ...o,
});

describe("iacRowLabel", () => {
  it("drift", () => {
    expect(iacRowLabel(mk({ status: "drift", driftCount: 3, plannedChanges: 2 }), true, NOW)).toBe(
      `Drift: 3 objects changed outside Terraform · checked ${age} · an apply would make 2 changes`,
    );
    expect(iacRowLabel(mk({ status: "drift", driftCount: null }), true, NOW)).toBe(
      `Drift: count unknown · checked ${age}`,
    );
  });
  it("singular counts", () => {
    expect(iacRowLabel(mk({ status: "drift", driftCount: 1, plannedChanges: 1 }), true, NOW)).toBe(
      `Drift: 1 object changed outside Terraform · checked ${age} · an apply would make 1 change`,
    );
  });
  it("clamps a long label to 200 characters", () => {
    const label = iacRowLabel(mk({ status: "failed", reason: "x".repeat(500) }), true, NOW);
    expect(label).toHaveLength(200);
    expect(label.endsWith("…")).toBe(true);
    const short = iacRowLabel(mk({ status: "failed", reason: "y".repeat(10) }), true, NOW);
    expect(short.endsWith("…")).toBe(false);
  });
  it("clean", () => {
    expect(iacRowLabel(mk({}), true, NOW)).toBe(`No drift · checked ${age}`);
  });
  it("failed and busy", () => {
    expect(
      iacRowLabel(mk({ status: "failed", reason: "boom", observedDriftCount: 4 }), true, NOW),
    ).toBe("Last check failed: boom · last seen drift: 4");
    expect(iacRowLabel(mk({ status: "failed" }), true, NOW)).toBe("Last check failed");
    expect(
      iacRowLabel(mk({ status: "busy", reason: "locked", observedDriftCount: 1 }), true, NOW),
    ).toBe("Last check found the workdir busy: locked · last seen drift: 1");
    expect(iacRowLabel(mk({ status: "busy" }), true, NOW)).toBe(
      "Last check found the workdir busy",
    );
  });
  it("unknown status and ancestor", () => {
    expect(iacRowLabel(mk({ status: "queued" }), true, NOW)).toBe(`queued · checked ${age}`);
    expect(iacRowLabel(mk({}), false, NOW)).toBe(
      `No drift · checked ${age} · in approved workdir /srv/infra`,
    );
  });
});

describe("isCopyableWorkdir", () => {
  it("accepts a plain path", () => {
    expect(isCopyableWorkdir("/srv/infra")).toBe(true);
  });
  it("accepts a drive path with single backslashes", () => {
    expect(isCopyableWorkdir("C:\\infra\\prod")).toBe(true);
  });
  it.each([
    'a"b',
    "a`b",
    "a$b",
    "a!b",
    "a%b",
    "a\nb",
    "a\rb",
    "a\u0085b",
    "a\\",
    "\\\\server\\share",
    "a\\\\b",
    "a\u2018b",
    "a\u2019b",
    "a\u201ab",
    "a\u201bb",
    "a\u201cb",
    "a\u201db",
    "a\u201eb",
    "a\u202eb",
    "a\u200bb",
    "a\ufeffb",
    "a\u2028b",
    "a\u2029b",
  ])("rejects %j", (w) => {
    expect(isCopyableWorkdir(w)).toBe(false);
  });
});

describe("renderIacDrift", () => {
  it("renders a drift finding with commands", () => {
    const md = renderIacDrift(
      { kind: "ok", findings: [mk({ status: "drift", driftCount: 1, lines: ["aws_x.y"] })] },
      NOW,
    );
    expect(md).toContain("`/srv/infra`");
    expect(md).toContain("a schedule");
    expect(md).toContain('`nimbus iac drift --workdir "/srv/infra"`');
    expect(md).toContain('`nimbus iac accept-drift --workdir "/srv/infra"`');
    expect(md).toContain("you confirm by typing at the terminal; the editor cannot.");
    expect(md).toContain("aws_x.y");
  });
  it("no accept command unless drift; owner_cli wording; escaped starter", () => {
    const md = renderIacDrift(
      { kind: "ok", findings: [mk({ startedBy: "owner_cli" }), mk({ startedBy: "ro*bot" })] },
      NOW,
    );
    expect(md).not.toContain("accept-drift");
    expect(md).toContain("you, at the terminal");
    expect(md).toContain("ro\\*bot");
  });
  it("unsafe workdir gets no command", () => {
    const md = renderIacDrift(
      { kind: "ok", findings: [mk({ workdir: "/a$b", status: "drift" })] },
      NOW,
    );
    expect(md).not.toContain("nimbus iac drift --workdir");
    expect(md).toContain("quote the path by hand");
  });
  it("fences lines safely", () => {
    const md = renderIacDrift({ kind: "ok", findings: [mk({ lines: ["a ``` b"] })] }, NOW);
    expect(md).toContain("````");
  });
  it("empty and unsupported", () => {
    expect(renderIacDrift({ kind: "ok", findings: [] }, NOW)).toContain(
      "No drift check has run. Approve a Terraform workdir with `nimbus connector writes enable iac --workdir <dir>`, then run `nimbus iac drift`.",
    );
    expect(
      renderIacDrift({ kind: "unsupported", message: "This Gateway has no IaC drift." }, NOW),
    ).toContain("This Gateway has no IaC drift.");
  });
  it("keeps a multi-line workdir to one heading line", () => {
    const md = renderIacDrift({ kind: "ok", findings: [mk({ workdir: "/a\n# injected" })] }, NOW);
    expect(md.split("\n").some((l) => l.startsWith("# injected"))).toBe(false);
  });
  it("renders an out-of-range checkedAt without throwing", () => {
    expect(() =>
      renderIacDrift({ kind: "ok", findings: [mk({ checkedAt: 9e15 })] }, NOW),
    ).not.toThrow();
  });
});
describe("renderIacDrift without an answer", () => {
  it("says the Gateway is not connected", () => {
    expect(renderIacDrift({ kind: "disconnected" }, NOW)).toBe(
      "# IaC drift\n\nNot connected to the Nimbus Gateway.\n",
    );
  });
  it("says why the read failed, with the Gateway's text escaped", () => {
    expect(renderIacDrift({ kind: "failed", message: "a *b*" }, NOW)).toBe(
      "# IaC drift\n\nCould not read IaC drift: a \\*b\\*\n",
    );
  });
});
