import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  deleteModal,
  MAX_DOC_BYTES,
  NEW_WORKFLOW_TEXT,
  parseWorkflowDoc,
  saveImpact,
  saveModal,
  sentDescription,
  stepSummary,
  workflowDocText,
} from "../../src/workflows/authoring.js";

const doc = (o: Record<string, unknown>) =>
  JSON.stringify({ name: "wf", steps: [{ run: "go" }], ...o });
const fail = (text: string) => {
  const r = parseWorkflowDoc(text);
  if (r.ok) throw new Error("expected a refusal");
  return r.message;
};

describe("parseWorkflowDoc", () => {
  it("refuses what is not JSON, and names the CLI for YAML", () => {
    expect(fail("{ nope")).toContain("not JSON");
    expect(fail("name: wf\nsteps:\n  - run: x\n")).toContain("nimbus workflow save");
  });

  it("refuses a wrong shape", () => {
    for (const t of [
      "[]",
      JSON.stringify({ steps: [{ run: "x" }] }),
      doc({ name: "  " }),
      doc({ name: "a".repeat(201) }),
      doc({ name: "a\u202eb" }),
      doc({ description: 3 }),
      doc({ steps: [] }),
      doc({ steps: [1] }),
    ]) {
      expect(fail(t)).not.toBe("");
    }
  });

  it("refuses a run step without its prompt, naming the step", () => {
    expect(fail(doc({ steps: [{ prompt: "x" }] }))).toMatch(/step 1.*run/i);
    expect(fail(doc({ steps: [{ run: "a" }, { kind: "run" }] }))).toMatch(/step 2.*run/i);
    expect(fail(doc({ steps: [{ kind: "run", run: "" }] }))).toMatch(/step 1.*run/i);
    expect(fail(doc({ steps: [{ run: "a" }, { kind: 5 }] }))).toBe(
      "Step 2 has a kind that is not text.",
    );
  });

  it("leaves other kinds to the Gateway; trims the name; an absent description is undefined", () => {
    const r = parseWorkflowDoc(JSON.stringify({ name: " wf ", steps: [{ kind: "query" }] }));
    expect(r).toEqual({
      ok: true,
      doc: { name: "wf", description: undefined, steps: [{ kind: "query" }] },
    });
    const n = parseWorkflowDoc(doc({ description: null }));
    expect(n.ok && n.doc.description).toBeNull();
  });
});

describe("review fixes", () => {
  it("refuses a document nested too deeply, without throwing", () => {
    const deep = `{"name":"wf","steps":[{"run":"x","y":${"[".repeat(5000)}${"]".repeat(5000)}}]}`;
    expect(fail(deep)).toContain("nested");
    expect(parseWorkflowDoc(doc({ steps: [{ run: "x", y: [[[[1]]]] }] })).ok).toBe(true);
  });

  it("an opened workflow remembers which version it came from", () => {
    const text =
      workflowDocText({
        name: "wf",
        description: null,
        steps_json: '[{"run":"go"}]',
        updated_at: 42,
      }) ?? "";
    expect(JSON.parse(text)).toMatchObject({ basedOnUpdatedAt: 42 });
    const r = parseWorkflowDoc(text);
    expect(r.ok && r.doc.basedOn).toBe(42);
    expect(fail(doc({ basedOnUpdatedAt: "x" }))).toContain("basedOnUpdatedAt");
    const n = parseWorkflowDoc(NEW_WORKFLOW_TEXT);
    expect(n.ok && "basedOn" in n.doc).toBe(false);
  });
});

describe("canonicalJson", () => {
  it("ignores key order, keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe(
      canonicalJson({ a: { c: [3, { e: 2, f: 1 }], d: 2 }, b: 1 }),
    );
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });
});

describe("stepSummary", () => {
  it("counts by kind and lists write tools once", () => {
    expect(
      stepSummary([
        { run: "a" },
        { kind: "query" },
        { kind: "write", tool: "t" },
        { kind: "write", tool: "t" },
        { kind: "report" },
        { kind: "zzz" },
      ]),
    ).toEqual({ text: "6 steps: 1 model, 1 query, 2 write, 1 report, 1 other", tools: ["t"] });
    expect(stepSummary([{ run: "a" }]).text).toBe("1 step: 1 model");
  });
});

describe("the document", () => {
  it("a saved workflow round-trips; unreadable steps give nothing", () => {
    const text = workflowDocText({
      name: "wf",
      description: "d",
      steps_json: '[{"run":"go"}]',
      updated_at: 1,
    });
    expect(text).toContain('  "steps"');
    expect(parseWorkflowDoc(text ?? "")).toEqual({
      ok: true,
      doc: { name: "wf", description: "d", steps: [{ run: "go" }], basedOn: 1 },
    });
    expect(
      workflowDocText({ name: "wf", description: null, steps_json: "{", updated_at: 1 }),
    ).toBeUndefined();
    expect(
      workflowDocText({ name: "wf", description: null, steps_json: "{}", updated_at: 1 }),
    ).toBeUndefined();
  });

  it("the template parses", () => {
    const r = parseWorkflowDoc(NEW_WORKFLOW_TEXT);
    expect(r.ok && r.doc.name).toBe("new-workflow");
    expect(MAX_DOC_BYTES).toBe(256 * 1024);
  });
});

describe("saveImpact and sentDescription", () => {
  const existing = { description: "d", steps_json: '[{"run":"go","x":{"b":1,"a":2}}]' };
  const parsed = (o: Record<string, unknown>) => {
    const r = parseWorkflowDoc(doc(o));
    if (!r.ok) throw new Error(r.message);
    return r.doc;
  };

  it("new, unchanged, description only, steps", () => {
    expect(saveImpact(parsed({}), undefined)).toEqual({ kind: "new" });
    expect(
      saveImpact(parsed({ description: "d", steps: [{ x: { a: 2, b: 1 }, run: "go" }] }), existing),
    ).toEqual({
      kind: "unchanged",
    });
    expect(
      saveImpact(parsed({ description: "e", steps: [{ run: "go", x: { a: 2, b: 1 } }] }), existing),
    ).toEqual({
      kind: "replace",
      stepsChanged: false,
      descriptionChanged: true,
    });
    expect(saveImpact(parsed({ steps: [{ run: "other" }] }), existing)).toEqual({
      kind: "replace",
      stepsChanged: true,
      descriptionChanged: false,
    });
    expect(saveImpact(parsed({}), { description: null, steps_json: "{" })).toMatchObject({
      stepsChanged: true,
    });
  });

  it("an absent description keeps the saved one", () => {
    expect(sentDescription(parsed({}), existing)).toBe("d");
    expect(sentDescription(parsed({}), undefined)).toBeNull();
    expect(sentDescription(parsed({ description: null }), existing)).toBeNull();
    expect(sentDescription(parsed({ description: "n" }), existing)).toBe("n");
  });
});

describe("the modals", () => {
  const summary = { text: "2 steps: 1 query, 1 write", tools: ["gmail_$(x)_archive"] };
  const replace = { kind: "replace" as const, stepsChanged: true, descriptionChanged: false };

  it("a replace that changes steps says everything", () => {
    const m = saveModal("wf", replace, summary, 2);
    expect(m.button).toBe("Replace");
    expect(m.detail).toContain("schedule");
    expect(m.detail).toContain("2 standing approvals");
    expect(m.detail).toContain("blocked");
    expect(m.detail).toContain("suggestions");
    expect(m.detail).toContain(String.raw`gmail_\$(x)_archive`);
  });

  it("a description-only replace keeps the schedule line only", () => {
    const m = saveModal(
      "wf",
      { kind: "replace", stepsChanged: false, descriptionChanged: true },
      summary,
      2,
    );
    expect(m.detail).toContain("schedule");
    expect(m.detail).not.toContain("standing");
  });

  it("standing unknown, none, unread; a new workflow; an escaped name", () => {
    expect(saveModal("wf", replace, summary, "unknown").detail).toContain("could not be checked");
    expect(saveModal("wf", replace, summary, 0).detail).not.toContain("standing approval");
    expect(saveModal("wf", replace, summary, undefined).detail).not.toContain("standing approval");
    const n = saveModal("$(bad)\nwf", { kind: "new" }, summary, 1);
    expect(n.button).toBe("Save");
    expect(n.detail).not.toContain("schedule");
    expect(n.message).toContain(String.raw`\$(bad) wf`);
  });

  it("a known schedule is named in plain text; a known none drops the line", () => {
    const named = saveModal("wf", replace, summary, 0, { schedule: "0 8 * * 1", tz: "UTC" });
    expect(named.detail).toContain("runs on the schedule 0 8 * * 1 (UTC)");
    expect(named.detail).not.toContain("`");
    expect(named.detail).toContain("--schedule");
    expect(saveModal("wf", replace, summary, 0, null).detail).not.toContain("schedule");
    const noTz = saveModal("wf", replace, summary, 0, { schedule: "$(x)\n@daily", tz: null });
    expect(noTz.detail).toContain(String.raw`\$(x) @daily`);
    expect(noTz.detail).not.toContain("()");
    expect(deleteModal("wf", 0, { schedule: "@daily", tz: "UTC" }).detail).toContain(
      "Its schedule, @daily (UTC), goes too.",
    );
    expect(deleteModal("wf", 0, null).detail).not.toContain("schedule");
  });

  it("delete", () => {
    const d = deleteModal("$(x)", 3);
    expect(d.message).toContain(String.raw`\$(x)`);
    expect(d.detail).toContain("cannot be undone");
    expect(d.detail).toContain("schedule");
    expect(d.detail).toContain("Open Workflow as JSON");
    expect(d.detail).toContain("3 standing approvals");
    expect(deleteModal("wf", 1).detail).toContain("1 standing approval ");
    expect(deleteModal("wf", "unknown").detail).toContain("could not be checked");
    expect(deleteModal("wf", 0).detail).not.toContain("standing approval");
    expect(deleteModal("wf", undefined).detail).not.toContain("standing approval");
  });
});
