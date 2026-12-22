import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The dev-workflow-trio review found that nothing asserted "nothing absolute
// crosses into agentInvoke" beyond four call sites each independently doing the
// right thing — fine that day, no guardrail for the fifth. This is the
// assertion. Every agent-bound call goes through src/egress/gated-client.ts,
// which is the only file allowed to reach the raw client.
//
// If this fails, route the offending file through gateRawAgentInvoke /
// gateRawAskStream. Do NOT widen ALLOWED — that defeats the entire point.
//
// Guard the CALL shape (a leading dot), not the bare identifier, so interface
// declarations like `agentInvoke(input: string, ...)` do not false-positive.
// Same trick as no-raw-sql-guard.test.ts.

// The choke point itself, plus the five consumer modules. A consumer only ever
// holds a seam INJECTED by extension.ts, never a real NimbusClient. That is a
// convention, not a type-level fact: the seam's extra EgressMeta parameter does
// NOT stop a raw client satisfying it, since TypeScript assigns a function with
// fewer parameters to one with more. So this list is honour-system, and the
// assertion below is what carries the weight — what this list must never
// contain is extension.ts, the one place a real client exists: keeping it out
// is why a new surface cannot quietly wire an ungated client through.
const ALLOWED = [
  "egress/gated-client.ts",
  "scm/commands.ts",
  "lm-tools/lm-tools.ts",
  "chat/chat-controller.ts",
  "chat-participant/participant.ts",
  "diagnostics/commands.ts",
];
const CALLS = [".agentInvoke(", ".askStream(", ".workflowRunStream("];

// Every agents* call in src/ that is gated. The built-in briefs and the
// participant's three ops briefs alike — the only shape allowed to appear
// outside the choke point is the one documented exemption below.
const GATED_BRIEF_CALLS = [
  ".agentsWhy(",
  ".agentsGhost(",
  ".agentsOwnership(",
  ".agentsDecisions(",
  ".agentsGlossary(",
  ".agentsChangelog(",
  ".agentsConflicts(",
  ".agentsHuddle(",
  ".agentsJanitor(",
  ".agentsPreflight(",
  ".agentsCatchup(",
  ".agentsExpert(",
  ".agentsImpact(",
  ".agentsPremortem(",
  ".agentsOncall(",
  ".agentsStandup(",
  ".agentsNegotiate(",
  ".agentsExcellence(",
];

// agents* calls that are deliberately NOT gated.
//
// `.agentsWhyPeek(` is the only one, and it is on evidence rather than
// convenience: it takes no timeoutMs, returns synchronously, and carries no
// `brief` string or AgentBriefBase — it never reaches a model, so there is
// nothing for a pre-flight preview to show. Verified live: it answers in 1-5ms
// with raw git-blame and index fields.
const UNGATED_BY_DESIGN = [".agentsWhyPeek("];

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTsFiles(p));
    else if (entry.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

const SRC = join(__dirname, "..", "..", "src");
const REPO = join(__dirname, "..", "..");

describe("agent-bound calls have exactly one choke point", () => {
  const norm = (f: string): string => f.slice(REPO.length + 1).replace(/\\/g, "/");

  for (const call of CALLS) {
    test(`${call} appears only in the choke point and its known consumers`, () => {
      const offenders = listTsFiles(SRC)
        .map(norm)
        .filter((f) => readFileSync(join(REPO, f), "utf8").includes(call))
        .filter((f) => !ALLOWED.some((a) => f.endsWith(a)));
      expect(offenders).toEqual([]);
    });
  }

  // The invariant that actually matters: extension.ts is the only place holding
  // a real NimbusClient, so it must reach the agent solely through this module.
  //
  // Checks member ACCESS (".agentInvoke"), not just the call shape, because
  // `client.askStream.bind(client)` would otherwise sail straight past — it was
  // in fact the first thing written here.
  test("extension.ts never touches the raw client's agent methods", () => {
    const src = readFileSync(join(SRC, "extension.ts"), "utf8");
    for (const member of [".agentInvoke", ".askStream", ".workflowRunStream"]) {
      expect(src).not.toContain(member);
    }
  });

  // workflowCancel is deliberately NOT guarded: it STOPS egress rather than
  // causing any, so routing it through the gate would mean asking permission to
  // stop sending. workflowList / workflowListRuns are read-only and reach no
  // model. Only the run itself is agent-bound.
  test("workflow.cancel is reachable without the gate, by design", () => {
    const gated = readFileSync(join(SRC, "egress", "gated-client.ts"), "utf8");
    expect(gated).not.toContain(".workflowCancel(");
  });

  // Guards the guard: if the call shapes are ever renamed, the tests above
  // would pass vacuously by matching nothing at all.
  test("the choke point really does contain both call shapes", () => {
    const gated = readFileSync(join(SRC, "egress", "gated-client.ts"), "utf8");
    for (const call of CALLS) expect(gated).toContain(call);
  });

  // The brief family. Same invariant, narrower list — see GATED_BRIEF_CALLS.
  for (const call of GATED_BRIEF_CALLS) {
    test(`${call} appears only in the choke point`, () => {
      const offenders = listTsFiles(SRC)
        .map(norm)
        .filter((f) => readFileSync(join(REPO, f), "utf8").includes(call))
        .filter((f) => !f.endsWith("egress/gated-client.ts"));
      expect(offenders).toEqual([]);
    });
  }

  // Checks member ACCESS, not just the call shape, so `client.agentsWhy.bind(…)`
  // cannot sail past. The boundary matters: `.agentsWhy` is a PREFIX of
  // `.agentsWhyPeek`, which extension.ts legitimately calls — whyPeek is the
  // documented gate exemption. A bare substring check flagged it as a violation.
  test("extension.ts never touches the raw client's gated brief methods", () => {
    const src = readFileSync(join(SRC, "extension.ts"), "utf8");
    for (const member of GATED_BRIEF_CALLS.map((c) => c.slice(0, -1))) {
      const access = new RegExp(`${member.replace(".", "\\.")}(?![A-Za-z])`);
      expect(access.test(src), `${member} must not be reached directly`).toBe(false);
    }
  });

  test("the choke point really does contain every gated brief call shape", () => {
    const gated = readFileSync(join(SRC, "egress", "gated-client.ts"), "utf8");
    for (const call of GATED_BRIEF_CALLS) expect(gated).toContain(call);
  });

  // Discovered, not listed: a new agents* call anywhere in src/ shows up here
  // even if whoever added it never touched this file. That is the point — a
  // hand-maintained list can only catch names someone remembered to add, which
  // is exactly how an ungated agent call would slip in.
  //
  // It scans comments too, so prose must not spell a call shape literally.
  // Write "agents*" in comments, not a dotted example with a paren.
  test("whyPeek is the only agents* call exempt from the gate", () => {
    const found = new Set<string>();
    for (const file of listTsFiles(SRC)) {
      for (const m of readFileSync(file, "utf8").matchAll(/\.agents[A-Z]\w*\(/g)) {
        found.add(m[0]);
      }
    }
    const unaccounted = [...found].filter((c) => !GATED_BRIEF_CALLS.includes(c)).sort();
    expect(unaccounted).toEqual(UNGATED_BY_DESIGN);
  });
});

// The Gateway's pre-mortem has a write-capable variant that this extension must
// never request; the word appears nowhere in src/, comments included.
describe("pre-mortem write path", () => {
  test("no file under src/ contains the write-variant parameter name", () => {
    const needle = ["re", "propose"].join("");
    const offenders = listTsFiles(SRC).filter((f) => readFileSync(f, "utf8").includes(needle));
    expect(offenders).toEqual([]);
  });
});

// The chip, Who Is On Call and the handoff read the local index and reach no
// model, so they sit outside the gate. Nothing under src/oncall/ may reach a
// gated call, directly or by importing the choke point.
describe("on call reaches no gated call", () => {
  const ONCALL = join(SRC, "oncall");

  test("no file under src/oncall/ imports the gate or makes a gated call", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(ONCALL)) {
      const text = readFileSync(file, "utf8");
      if (text.includes("egress/gated-client")) offenders.push(`${file}: imports the gate`);
      for (const call of CALLS) if (text.includes(call)) offenders.push(`${file}: ${call}`);
      if (/\.agents[A-Z]/.test(text)) offenders.push(`${file}: an agents* call`);
    }
    expect(offenders).toEqual([]);
  });

  test("the scan sees the on-call files", () => {
    expect(listTsFiles(ONCALL).length).toBeGreaterThan(0);
  });
});

// The Incidents view reads the local index and reaches no model, so nothing
// under src/incidents/ may reach a gated call, import the choke point, or run
// anything in a terminal. Proposals are read only without storing, through one seam.
describe("incidents reach no gated call", () => {
  const INCIDENTS = join(SRC, "incidents");

  test("only the proposals seam names the proposals method, and it never stores", () => {
    // Needles built with join so this file does not trip other greps.
    const needles = [["incident", "Proposals"].join(""), ["incident", "proposals"].join(".")];
    const seam = join(INCIDENTS, "proposals-client.ts");
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      if (file === seam) continue;
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(offenders, "the proposals method is named only in its seam").toEqual([]);

    const text = readFileSync(seam, "utf8");
    const calls = text.match(/\.incidentProposals\([^)]*\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c, "every proposals call sends exactly { id, store: false }").toMatch(
        /^\.incidentProposals\(\{ id(: \w+)?, store: false \}\)$/,
      );
    }
  });

  test("only the incident commands import the proposals seam", () => {
    const importers: string[] = [];
    for (const file of listTsFiles(SRC)) {
      if (/from "\.{1,2}\/(incidents\/)?proposals-client\.js"/.test(readFileSync(file, "utf8")))
        importers.push(file);
    }
    expect(importers).toEqual([join(INCIDENTS, "commands.ts")]);
  });

  test("no file under src/ names the advisory switch, unscheduling or resuming a workflow", () => {
    // Needles built with join so this file does not trip other greps.
    const needles = [
      ["incident", "AdvisorySet"].join(""),
      ["incident", "advisorySet"].join("."),
      ["workflow", "Unschedule"].join(""),
      ["workflow", "unschedule"].join("."),
      ["workflow", "Resume"].join(""),
      ["workflow", "resume"].join("."),
    ];
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(
      offenders,
      "these writes stay at the terminal: the editor shows schedules and advisory mode, never changes them",
    ).toEqual([]);
  });

  test("no file under src/incidents/ imports the gate or makes a gated call", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(INCIDENTS)) {
      const text = readFileSync(file, "utf8");
      if (text.includes("egress/gated-client")) offenders.push(`${file}: imports the gate`);
      for (const call of CALLS) if (text.includes(call)) offenders.push(`${file}: ${call}`);
      if (/\.agents[A-Z]/.test(text)) offenders.push(`${file}: an agents* call`);
    }
    expect(offenders).toEqual([]);
  });

  test("no file under src/incidents/ opens or writes to a terminal", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(INCIDENTS)) {
      const text = readFileSync(file, "utf8");
      for (const n of ["createTerminal", "sendText"]) {
        if (text.includes(n)) offenders.push(`${file}: ${n}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the scan sees the incidents files", () => {
    expect(listTsFiles(INCIDENTS).length).toBeGreaterThan(0);
  });
});

// agents.negotiate takes a person; this extension is for the owner only.
describe("the contribution record is about you only", () => {
  test("no file under src/ containing agentsNegotiate contains personId", () => {
    const offenders = listTsFiles(SRC).filter((f) => {
      const text = readFileSync(f, "utf8");
      return text.includes("agentsNegotiate") && text.includes("personId");
    });
    expect(
      offenders,
      "owner ruling 2026-12-15: agents.negotiate is for you only; never send a person",
    ).toEqual([]);
  });

  test("the scan sees gated-client.ts", () => {
    const withNegotiate = listTsFiles(SRC).filter((f) =>
      readFileSync(f, "utf8").includes("agentsNegotiate"),
    );
    expect(
      withNegotiate.some((f) => f.replace(/\\/g, "/").endsWith("egress/gated-client.ts")),
    ).toBe(true);
  });
});

// The morning briefing, the tour and Show Person read the local index and reach
// no model, so they sit outside the gate. Nothing under their folders may reach
// a gated call, import the choke point, or run anything in a terminal.
describe("briefing, tour, people and cost reach no gated call", () => {
  const DIRS = [
    "briefing",
    "tour",
    "people",
    "cost",
    "standing",
    "memory",
    "tribal",
    "extensions",
    "share",
  ].map((d) => join(SRC, d));
  const files = (): string[] => DIRS.flatMap((d) => listTsFiles(d));

  test("no file under src/briefing/, src/tour/ or src/people/ imports the gate or makes a gated call", () => {
    const offenders: string[] = [];
    for (const file of files()) {
      const text = readFileSync(file, "utf8");
      if (text.includes("egress/gated-client")) offenders.push(`${file}: imports the gate`);
      for (const call of CALLS) if (text.includes(call)) offenders.push(`${file}: ${call}`);
      if (/\.agents[A-Z]/.test(text)) offenders.push(`${file}: an agents* call`);
    }
    expect(offenders).toEqual([]);
  });

  test("no file under src/briefing/, src/tour/ or src/people/ opens or writes to a terminal", () => {
    const offenders: string[] = [];
    for (const file of files()) {
      const text = readFileSync(file, "utf8");
      for (const n of ["createTerminal", "sendText"]) {
        if (text.includes(n)) offenders.push(`${file}: ${n}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("no file under src/ names the cost report methods", () => {
    // cost.report.* writes a report and delivers it to a channel: the terminal's job.
    const needles = [["cost", "Report"].join(""), ["cost", "report"].join(".")];
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(offenders).toEqual([]);
  });

  test("no file under src/ names a standing-approval write", () => {
    // Creating, resuming, pausing, revoking and dismissing stay at the terminal;
    // the Gateway does not gate the last three by connection kind.
    const verbs = ["Add", "Pause", "Resume", "Revoke", "DismissSuggestion"];
    const needles = [
      ...verbs.map((v) => ["standing", v].join("")),
      ...verbs.map((v) => ["standing", v[0]?.toLowerCase() + v.slice(1)].join(".")),
    ];
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(needles).toContain(["standing", "dismissSuggestion"].join("."));
    expect(offenders).toEqual([]);
  });

  test("no file under src/ names a memory or tribal-knowledge write", () => {
    // Forgetting, and starting, stopping, scanning, dismissing or capturing a
    // question cluster, stay at the terminal.
    const tribal = ["Start", "Stop", "Scan", "Dismiss", "Capture"];
    const needles = [
      ["memory", "Forget"].join(""),
      ["memory", "forget"].join("."),
      ...tribal.map((v) => ["tribal", v].join("")),
      ...tribal.map((v) => ["tribal", v.toLowerCase()].join(".")),
    ];
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(needles).toHaveLength(12);
    expect(needles).toContain(["tribal", "capture"].join("."));
    expect(offenders).toEqual([]);
  });

  test("no file under src/ names an extension-registry write", () => {
    // Adding, refreshing and removing a registry, installing and cloning a
    // source pin a trust root, write the database or install code: the terminal's.
    const verbs = ["Add", "Refresh", "Remove", "Install", "CloneSource"];
    const needles = [
      ...verbs.map((v) => ["registry", v].join("")),
      ...verbs.map((v) => ["registry", v[0]?.toLowerCase() + v.slice(1)].join(".")),
    ];
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(needles).toHaveLength(10);
    expect(needles).toContain(["registry", "cloneSource"].join("."));
    expect(offenders).toEqual([]);
  });

  test("no file under src/ names replaying, pruning or the signing key", () => {
    const verbs = ["Replay", "Prune", "Pubkey"];
    const needles = [
      ...verbs.map((v) => ["share", v].join("")),
      ...verbs.map((v) => ["share", v[0]?.toLowerCase() + v.slice(1)].join(".")),
    ];
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(needles).toHaveLength(6);
    expect(offenders).toEqual([]);
  });

  test("only the create seam names creating a share and its consent", () => {
    // Needles built with join so this file does not trip other greps.
    const verbs = ["Create", "ApprovalRespond", "ApprovalRequest"];
    const needles = [
      ...verbs.map((v) => ["share", v].join("")),
      ...verbs.map((v) => ["share", v[0]?.toLowerCase() + v.slice(1)].join(".")),
    ];
    const seam = join(SRC, "share", "create-client.ts");
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      if (file === seam) continue;
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(needles).toContain(["share", "approvalRespond"].join("."));
    expect(offenders).toEqual([]);
    const seamText = readFileSync(seam, "utf8");
    expect(seamText).toContain(["subscribe", "Share", "ApprovalRequest"].join(""));
  });

  test("only the share-create commands import the create seam", () => {
    const importers: string[] = [];
    for (const file of listTsFiles(SRC)) {
      if (/from "(\.{1,2}\/)+(share\/)?create-client\.js"/.test(readFileSync(file, "utf8")))
        importers.push(file);
    }
    expect(importers).toEqual([join(SRC, "share", "create-commands.ts")]);
  });

  test("the scan sees the briefing, tour, people, cost, standing, memory, tribal, extensions and share files", () => {
    for (const d of DIRS) expect(listTsFiles(d).length, d).toBeGreaterThan(0);
  });
});

// Running a briefing composes a new one and may raise a desktop notification;
// the editor only reads stored runs. The method appears nowhere in src/.
describe("a briefing is never run", () => {
  // Needles built with join so this file does not trip other greps.
  const needles = [["briefing", "RunNow"].join(""), ["briefing", "runNow"].join(".")];

  test("no file under src/ names the run-now method", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(offenders, "owner ruling 2026-12-15: running a briefing stays at the terminal").toEqual(
      [],
    );
  });

  test("the scan sees the files", () => {
    const all = listTsFiles(SRC).map((f) => f.replace(/\\/g, "/"));
    expect(all.some((f) => f.endsWith("src/briefing/client.ts"))).toBe(true);
    expect(all.length).toBeGreaterThan(100);
  });
});

// The approvals queue is read-only: an editor connection may list and read
// proposals, never approve or decline them (the Gateway refuses both, and only
// a person at a terminal may approve). Nothing under src/approvals/ reaches a
// gated call or a terminal; the terminal typing lives in extension.ts.
describe("the approvals queue is read-only", () => {
  const APPROVALS = join(SRC, "approvals");

  test("no file under src/ names approve or decline", () => {
    // Needles built with join so this file does not trip other greps.
    const needles = [
      ["approvals", "Approve"].join(""),
      ["approvals", "Decline"].join(""),
      ["approvals", "approve"].join("."),
      ["approvals", "decline"].join("."),
    ];
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(offenders, "approving stays at the terminal").toEqual([]);
  });

  test("no file under src/approvals/ imports the gate or makes a gated call", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(APPROVALS)) {
      const text = readFileSync(file, "utf8");
      if (text.includes("egress/gated-client")) offenders.push(`${file}: imports the gate`);
      for (const call of CALLS) if (text.includes(call)) offenders.push(`${file}: ${call}`);
      if (/\.agents[A-Z]/.test(text)) offenders.push(`${file}: an agents* call`);
    }
    expect(offenders).toEqual([]);
  });

  test("no file under src/approvals/ opens or writes to a terminal", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(APPROVALS)) {
      const text = readFileSync(file, "utf8");
      for (const n of ["createTerminal", "sendText"]) {
        if (text.includes(n)) offenders.push(`${file}: ${n}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the scan sees the approvals files", () => {
    expect(listTsFiles(APPROVALS).length).toBeGreaterThan(0);
  });
});
