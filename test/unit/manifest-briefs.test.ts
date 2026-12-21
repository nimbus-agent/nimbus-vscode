import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { BRIEF_CATALOG, needsEditor } from "../../src/briefs/catalog.js";
import { commands, editorContext, itemContext, palette } from "./helpers/manifest.js";

describe("extension manifest: briefs", () => {
  test("every catalog brief is a contributed command under the Nimbus category", () => {
    for (const spec of BRIEF_CATALOG) {
      const entry = commands.find((c) => c.command === spec.command);
      expect(entry, `${spec.command} must be contributed`).toBeDefined();
      expect(entry?.title).toBe(spec.label);
      expect(entry?.category).toBe("Nimbus");
    }
  });

  test("the file-scoped briefs appear in the editor context menu", () => {
    for (const spec of BRIEF_CATALOG.filter(needsEditor)) {
      const entry = editorContext.find((e) => e.command === spec.command);
      expect(entry, `${spec.command} must be in editor/context`).toBeDefined();
      expect(entry?.when).toBe("editorTextFocus");
    }
  });

  test("huddle needs no editor, so it is not in the editor context menu", () => {
    expect(editorContext.find((e) => e.command === "nimbus.brief.huddle")).toBeUndefined();
  });

  // Opening the palette moves focus off the editor, so a focus clause would
  // hide the command exactly when it is being searched for. Same rule
  // manifest-command-palette.test.ts already enforces globally.
  test("palette entries for briefs never gate on keyboard focus", () => {
    for (const spec of BRIEF_CATALOG) {
      const entry = palette.find((e) => e.command === spec.command);
      if (entry?.when !== undefined) expect(entry.when).not.toContain("Focus");
    }
  });

  test("the file-scoped briefs are palette-gated on an open editor", () => {
    for (const spec of BRIEF_CATALOG.filter(needsEditor)) {
      expect(palette.find((e) => e.command === spec.command)?.when).toBe("editorIsOpen");
    }
  });

  test("the prompted briefs are not in the editor context menu", () => {
    for (const spec of BRIEF_CATALOG.filter((b) => b.context === "prompted")) {
      expect(editorContext.find((e) => e.command === spec.command)).toBeUndefined();
    }
  });

  // They prompt for everything they need, so gating them on an open editor would
  // hide them exactly when a tree row or the palette is the entry point.
  test("the prompted briefs are not palette-gated on an open editor", () => {
    for (const spec of BRIEF_CATALOG.filter((b) => b.context === "prompted")) {
      expect(palette.find((e) => e.command === spec.command)?.when).not.toBe("editorIsOpen");
    }
  });
  // An incident brief takes a row, an incident, a service or you: never an
  // editor, so it is palette-visible, off the editor menu, and on PagerDuty
  // incident rows only.
  test("the incident briefs are palette-visible and on PagerDuty incident rows only", () => {
    const incident = BRIEF_CATALOG.filter((b) => b.context === "incident");
    expect(incident.map((b) => b.command)).toEqual(["nimbus.brief.oncall"]);
    for (const spec of incident) {
      expect(palette.find((e) => e.command === spec.command)).toBeUndefined();
      expect(editorContext.find((e) => e.command === spec.command)).toBeUndefined();
      expect(itemContext.filter((e) => e.command === spec.command).map((e) => e.when)).toEqual([
        // A regex since rows with a service carry `.service` after `.pagerduty`.
        String.raw`view == nimbus.incidentsView && viewItem =~ /^nimbus\.incident\.pagerduty/`,
      ]);
    }
  });
});

describe("extension manifest: team-day briefs", () => {
  test("are contributed, palette-visible and off the editor menu", () => {
    for (const id of ["standup", "negotiate", "excellence"]) {
      const command = `nimbus.brief.${id}`;
      expect(commands.some((c) => c.command === command)).toBe(true);
      expect(palette.find((e) => e.command === command)).toBeUndefined();
      expect(editorContext.find((e) => e.command === command)).toBeUndefined();
    }
  });
});

describe("extension manifest: pre-mortem", () => {
  test("is contributed and palette-visible", () => {
    expect(commands.find((c) => c.command === "nimbus.premortem")?.title).toBe(
      "Pre-mortem an Epic…",
    );
    expect(palette.find((e) => e.command === "nimbus.premortem")).toBeUndefined();
  });

  test("is in no menu and not in BRIEF_CATALOG", () => {
    expect(BRIEF_CATALOG.some((b) => b.command === "nimbus.premortem")).toBe(false);
    expect(editorContext.find((e) => e.command === "nimbus.premortem")).toBeUndefined();
    const raw = JSON.stringify(
      (
        JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
          contributes: { menus: unknown };
        }
      ).contributes.menus,
    );
    expect(raw).not.toContain("nimbus.premortem");
  });
});
