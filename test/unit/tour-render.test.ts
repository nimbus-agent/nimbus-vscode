import type { TourPlanResult, TourStep } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { COMMAND_HIDDEN, commandBlock, renderTour, TOUR_TITLE } from "../../src/tour/render.js";

const NOW = new Date(2026, 11, 15, 9, 0, 0).getTime();

function step(over: Record<string, unknown> = {}): TourStep {
  return {
    kind: "why",
    title: "Why this exists",
    command: "nimbus why /a/b.ts --line 3",
    args: ["why", "/a/b.ts", "--line", "3"],
    reason: "a symbol",
    ...over,
  } as TourStep;
}
function plan(over: Partial<TourPlanResult> = {}): TourPlanResult {
  return { steps: [], more: [], skipped: [], t0: NOW, ...over };
}

describe("tour render", () => {
  it("has the title", () => {
    expect(TOUR_TITLE).toBe("Nimbus tour.md");
  });

  it("header, planned time and the statement, even with no steps", () => {
    const out = renderTour(plan(), NOW);
    expect(out).toContain("# A tour of what Nimbus has indexed");
    expect(out).toContain("Planned ");
    expect(out).toContain("This tour is not about the folder open here.");
    expect(out).toContain("the editor does not run them.");
  });

  it("numbers steps, then continues numbering through more", () => {
    const out = renderTour(
      plan({ steps: [step(), step({ title: "Two" })], more: [step({ title: "Three" })] }),
      NOW,
    );
    expect(out).toContain("### 1. Why this exists");
    expect(out).toContain("### 2. Two");
    expect(out).toContain("### 3. Three");
    expect(out).toContain("More, if you want them:");
    expect(out.indexOf("More, if you want them:")).toBeLessThan(out.indexOf("### 3."));
    expect(out).toContain("```sh\nnimbus why /a/b.ts --line 3\n```");
  });

  it("lists skipped with kind labels and an unknown kind in code", () => {
    const out = renderTour(
      plan({
        steps: [step()],
        skipped: [
          { kind: "owners", reason: "no roots" },
          { kind: "weird", reason: "x" },
        ],
      }),
      NOW,
    );
    expect(out).toContain("Not in this tour:");
    expect(out).toContain("Who owns this code: no roots");
    expect(out).toContain("`weird`: x");
    expect(out).not.toContain("Each skipped step above says why.");
  });

  it("an empty tour says so, and points at skips only when there are some", () => {
    expect(renderTour(plan(), NOW)).toContain("Nimbus found nothing to tour yet.");
    expect(renderTour(plan(), NOW)).not.toContain("Each skipped step above says why.");
    const out = renderTour(plan({ skipped: [{ kind: "glossary", reason: "empty" }] }), NOW);
    expect(out).toContain("Nimbus found nothing to tour yet.");
    expect(out).toContain("Each skipped step above says why.");
  });

  it("header states the owner's statement verbatim, and an unusable t0 reads unknown", () => {
    const out = renderTour({ ...plan(), t0: "x" } as unknown as TourPlanResult, NOW);
    expect(out).toContain("Planned unknown.");
    expect(out).toContain(
      "This tour is not about the folder open here. Its first step, when there is one, picks code from the first of the Gateway's configured roots that has indexed code; every other step reads the whole index. Each step is a command to run at the terminal; the editor does not run them.",
    );
  });

  it("footer", () => {
    expect(renderTour(plan(), NOW)).toContain(
      "The whole tour, at the terminal:\n\n```sh\nnimbus wow\n```",
    );
  });

  it("escapes an oncall reason and leaves no live link or fence", () => {
    const out = renderTour(
      plan({
        steps: [step({ kind: "oncall", reason: "incident: [x](command:nimbus.evil)\n```" })],
      }),
      NOW,
    );
    expect(out).toContain("incident: \\[x\\](command:nimbus.evil)");
    expect(out).not.toContain("[x](command");
    expect(out.match(/```/g)?.length).toBe(4);
  });

  it("clamps titles at 200 and reasons at 500", () => {
    const out = renderTour(
      plan({ steps: [step({ title: "t".repeat(300), reason: "r".repeat(700) })] }),
      NOW,
    );
    expect(out).toContain(`${"t".repeat(200)}…`);
    expect(out).not.toContain("t".repeat(201));
    expect(out).toContain(`${"r".repeat(500)}…`);
  });

  it("never reads args", () => {
    const s = step();
    Object.defineProperty(s, "args", {
      get() {
        throw new Error("args read");
      },
    });
    expect(() => renderTour(plan({ steps: [s], more: [s] }), NOW)).not.toThrow();
  });

  it("odd shapes degrade", () => {
    const bad = { steps: "no", more: null, skipped: [null, { kind: "", reason: 4 }], t0: "x" };
    expect(() => renderTour(bad as unknown as TourPlanResult, NOW)).not.toThrow();
  });

  it("treats a blank skipped kind as absent, not an empty code span", () => {
    const out = renderTour(plan({ skipped: [{ kind: "  ", reason: "why" }] }), NOW);
    expect(out).not.toContain("`  `");
    expect(out).not.toMatch(/`` |- ``/);
  });

  it("never renders an e-mail from unknown keys", () => {
    const SENT = "sentinel@x.invalid";
    const out = renderTour(
      {
        ...plan({
          steps: [step({ canonicalEmail: SENT, email: SENT })],
          more: [step({ owner: SENT })],
          skipped: [{ kind: "why", reason: "r", contact: SENT } as never],
        }),
        author: SENT,
      } as TourPlanResult,
      NOW,
    );
    expect(out).not.toContain(SENT);
  });

  it("shows a hidden-command sentence when the command is unsafe", () => {
    const out = renderTour(plan({ steps: [step({ command: "nimbus why $HOME" })] }), NOW);
    expect(out).toContain(COMMAND_HIDDEN);
    expect(out).not.toContain("$HOME");
  });
});

describe("commandBlock", () => {
  const fence = (c: string) => `\`\`\`sh\n${c}\n\`\`\``;
  it.each([
    "nimbus why /a/b.ts --line 3",
    'nimbus why "C:\\\\Users\\\\Dana Ruiz\\\\a.ts" --line 3',
    'nimbus why "C:\\Users\\Dana Ruiz\\a.ts" --line 3',
  ])("accepts %s", (c) => {
    expect(commandBlock(c)).toBe(fence(c));
  });

  it.each([
    'nimbus why "%USERPROFILE%\\a.ts"',
    'nimbus why "a!!b"',
    'nimbus why "a\\" & calc & \\"b"',
    "nimbus why `id`",
    "nimbus why $(id)",
    "nimbus why $HOME",
    'nimbus why "$env:USERPROFILE"',
    "nimbus why a\nrm -rf x",
    "rm -rf x",
    "nimbusx why",
    "nimbus why /tmp/a\\b.ts",
    "nimbus why a\\ b",
    'nimbus why "unterminated',
    'nimbus why "a\u201C ; hostname ; \u201Db"',
    "nimbus why a\u201Cb",
    "nimbus why a\u201Db",
    "nimbus why a\u201Eb",
    "nimbus why a ; hostname",
    "nimbus why a & calc",
    "nimbus why a && calc",
    "nimbus why a | calc",
    "nimbus why a > f",
    "nimbus why a < f",
    "nimbus why (calc)",
    "nimbus why @(calc)",
    "nimbus why *.ts",
    "nimbus why a?.ts",
    "nimbus why [ab].ts",
    "nimbus why {a,b}.ts",
    "nimbus why ~/a.ts",
    "nimbus why a #b",
    "nimbus why 'a b'",
    "nimbus why a^&calc",
    "nimbus why a^",
    "nimbus why @HOME",
    "nimbus why =ls",
    'nimbus why "\\\\server\\share\\a.ts"',
    'nimbus why "/tmp/a\\b.ts"',
    "nimbus why C:\\repo\\a.ts --line 3",
    'nimbus why a"b"c',
    'nimbus why ""@HOME',
    'nimbus why ""@env:GITHUB_TOKEN',
    'nimbus why "x"@a',
    'nimbus why "C:\\a"@HOME',
    'nimbus why "C:\\a"b',
    'nimbus why "C:\\a""C:\\b"',
    'nimbus why x""@HOME',
    "nimbus why caf\u00e9",
    "nimbus  why\u00a0a",
  ])("refuses %j", (c) => {
    expect(commandBlock(c)).toBe(COMMAND_HIDDEN);
  });

  it("states the sentence", () => {
    expect(COMMAND_HIDDEN).toBe(
      "This step's command is not shown: it holds characters a shell would expand. Run `nimbus wow` at the terminal to see it.",
    );
  });

  it("refuses a command that is not a string", () => {
    expect(commandBlock(undefined as unknown as string)).toBe(COMMAND_HIDDEN);
  });
});

describe("a tour aimed at a folder", () => {
  it("names the root as one line of inline code, whatever it holds", () => {
    const md = renderTour(plan({ root: "/w/a`b\n# Injected" }), NOW);
    expect(md).toContain("This tour is aimed at ");
    expect(md).not.toContain("\n# Injected");
    expect(md).not.toContain("not about the folder open here");
  });

  it("an empty root is treated as no root", () => {
    expect(renderTour(plan({ root: "" }), NOW)).toContain("not about the folder open here");
  });
});
