import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CALLS, listTsFiles, SRC } from "./helpers/source-scan.js";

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
// holds a seam INJECTED by the composition root, never a real NimbusClient. That
// is a convention, not a type-level fact: the seam's extra EgressMeta parameter
// does NOT stop a raw client satisfying it, since TypeScript assigns a function
// with fewer parameters to one with more. So this list is honour-system, and the
// assertion below is what carries the weight — what this list must never contain
// is a file of the composition root, the one place a real client exists: keeping
// them out is why a new surface cannot quietly wire an ungated client through.
const ALLOWED = [
  "egress/gated-client.ts",
  "scm/commands.ts",
  "lm-tools/lm-tools.ts",
  "chat/chat-controller.ts",
  "chat-participant/participant.ts",
  "diagnostics/commands.ts",
];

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
const REPO = join(__dirname, "..", "..");

// The composition root: extension.ts and the activation modules it calls. They
// hold the real client; every other module is handed a seam.
const ROOT_FILES = [join(SRC, "extension.ts"), ...listTsFiles(join(SRC, "activation"))];

/** Member ACCESS, not a call shape. `.agentsWhy` is a prefix of the exempt `.agentsWhyPeek`. */
const reaches = (text: string, member: string): boolean =>
  new RegExp(`${member.replace(".", "\\.")}(?![A-Za-z])`).test(text);

function rootFilesReaching(members: readonly string[]): string[] {
  return ROOT_FILES.flatMap((file) => {
    const text = readFileSync(file, "utf8");
    return members.filter((m) => reaches(text, m)).map((m) => `${file}: ${m}`);
  });
}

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

  // The invariant that actually matters: the composition root is the only place
  // holding a real NimbusClient, so it must reach the agent solely through the
  // gate module.
  //
  // Checks member ACCESS (".agentInvoke"), not just the call shape, because
  // `client.askStream.bind(client)` would otherwise sail straight past — it was
  // in fact the first thing written here.
  test("the composition root never touches the raw client's agent methods", () => {
    expect(rootFilesReaching([".agentInvoke", ".askStream", ".workflowRunStream"])).toEqual([]);
  });

  test("the composition root scan sees the activation modules", () => {
    expect(ROOT_FILES.length).toBeGreaterThan(40);
  });

  test("the member check catches a bound method and lets the exempt call through", () => {
    expect(reaches("client.askStream.bind(client)", ".askStream")).toBe(true);
    expect(reaches("client.agentsWhy(p)", ".agentsWhy")).toBe(true);
    expect(reaches("client.agentsWhyPeek(p)", ".agentsWhy")).toBe(false);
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

  // The boundary in `reaches` matters here: the root legitimately calls whyPeek,
  // the documented gate exemption, and a bare substring check flagged it.
  test("the composition root never touches the raw client's gated brief methods", () => {
    expect(rootFilesReaching(GATED_BRIEF_CALLS.map((c) => c.slice(0, -1)))).toEqual([]);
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
