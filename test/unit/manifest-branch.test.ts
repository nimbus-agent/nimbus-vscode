import { describe, expect, test } from "vitest";

import {
  commands,
  configProperties,
  contributes,
  itemContext,
  palette,
  views,
  viewTitle,
  welcome,
} from "./helpers/manifest.js";

const VIEW = "nimbus.branchView";

const VISIBLE: ReadonlyArray<readonly [string, string]> = [
  // `Sync Now` alone is taken by nimbus.syncConnector.
  ["nimbus.branch.syncNow", "Sync Branch Now"],
  ["nimbus.refreshBranch", "Refresh Your Branch"],
];

// Each takes an argument that only a row or a hover link carries.
const HIDDEN = ["nimbus.branch.openUrl", "nimbus.branch.goToComment", "nimbus.branch.openOnForge"];

// The review walkthrough's commands: id, title, icon (or none).
const WALK: ReadonlyArray<readonly [string, string, string | undefined]> = [
  ["nimbus.branch.nextComment", "Next Review Comment", "$(arrow-down)"],
  ["nimbus.branch.previousComment", "Previous Review Comment", "$(arrow-up)"],
  ["nimbus.branch.goToComment", "Go to Review Comment", undefined],
  ["nimbus.branch.markHandled", "Mark Review Thread Handled", "$(check)"],
  ["nimbus.branch.markUnhandled", "Mark Review Thread Unhandled", "$(discard)"],
  ["nimbus.branch.openOnForge", "Open Review Comment on Forge", undefined],
  ["nimbus.branch.showHandled", "Show Handled Threads", "$(eye)"],
  ["nimbus.branch.hideHandled", "Hide Handled Threads", "$(eye-closed)"],
  ["nimbus.branch.suggestFix", "Suggest a Fix for Review Comment", "$(lightbulb)"],
  ["nimbus.branch.draftReply", "Draft Reply to Review Comment", "$(comment)"],
];

// Palette-visible: each works with no argument (the active step, or a toggle).
const WALK_VISIBLE = [
  "nimbus.branch.nextComment",
  "nimbus.branch.previousComment",
  "nimbus.branch.markHandled",
  "nimbus.branch.markUnhandled",
  "nimbus.branch.suggestFix",
  "nimbus.branch.draftReply",
];

describe("extension manifest: Your branch", () => {
  test("the view is contributed to the nimbus container, after Connectors", () => {
    expect(views.find((v) => v.id === VIEW)?.name).toBe("Your Branch");
    const ids = views.map((v) => v.id);
    expect(ids.indexOf(VIEW)).toBe(ids.indexOf("nimbus.connectorsView") + 1);
  });

  test("it has a disconnected welcome, like every other Nimbus view", () => {
    expect(welcome.find((w) => w.view === VIEW)?.when).toBe("!nimbus.connected");
  });

  test("Sync Branch Now and Refresh are declared, palette-visible and in the title bar", () => {
    for (const [id, title] of VISIBLE) {
      const entry = commands.find((c) => c.command === id);
      expect(entry?.title, id).toBe(title);
      expect(entry?.category, id).toBe("Nimbus");
      expect(palette.find((m) => m.command === id)?.when, id).not.toBe("false");
      const bar = viewTitle.find((m) => m.command === id);
      expect(bar?.when, id).toBe(`view == ${VIEW}`);
      expect(bar?.group, id).toBe("navigation");
    }
  });

  test("the row-only commands are declared and hidden from the palette", () => {
    for (const id of HIDDEN) {
      expect(
        commands.find((c) => c.command === id),
        id,
      ).toBeDefined();
      expect(palette.find((m) => m.command === id)?.when, id).toBe("false");
    }
  });

  test("the walkthrough commands are declared with their titles and icons", () => {
    for (const [id, title, icon] of WALK) {
      const entry = commands.find((c) => c.command === id);
      expect(entry?.title, id).toBe(title);
      expect(entry?.category, id).toBe("Nimbus");
      expect(entry?.icon, id).toBe(icon);
    }
  });

  test("openComment is gone: rows step through the walkthrough instead", () => {
    expect(commands.some((c) => c.command === "nimbus.branch.openComment")).toBe(false);
    expect(palette.some((m) => m.command === "nimbus.branch.openComment")).toBe(false);
  });

  test("the argument-free walkthrough commands stay in the palette", () => {
    for (const id of WALK_VISIBLE) {
      const when = palette.find((m) => m.command === id)?.when;
      expect(when === undefined || when !== "false", id).toBe(true);
    }
  });

  test("Show / Hide Handled are offered in the palette only when they would change something", () => {
    expect(palette.find((m) => m.command === "nimbus.branch.showHandled")?.when).toBe(
      "!nimbus.branch.showingHandled",
    );
    expect(palette.find((m) => m.command === "nimbus.branch.hideHandled")?.when).toBe(
      "nimbus.branch.showingHandled",
    );
  });

  test("the view title carries Next and the show / hide toggle", () => {
    const entry = (id: string) => viewTitle.filter((m) => m.command === id);
    expect(entry("nimbus.branch.nextComment")).toEqual([
      { command: "nimbus.branch.nextComment", when: `view == ${VIEW}`, group: "navigation@0" },
    ]);
    expect(entry("nimbus.branch.showHandled")).toEqual([
      {
        command: "nimbus.branch.showHandled",
        when: `view == ${VIEW} && !nimbus.branch.showingHandled`,
        group: "navigation@3",
      },
    ]);
    expect(entry("nimbus.branch.hideHandled")).toEqual([
      {
        command: "nimbus.branch.hideHandled",
        when: `view == ${VIEW} && nimbus.branch.showingHandled`,
        group: "navigation@3",
      },
    ]);
  });

  test("Pre-review is palette-visible and acts on the pull-request row, inline and in the menu", () => {
    const decl = commands.find((c) => c.command === "nimbus.preReview");
    expect(decl?.title).toBe("Pre-review Your Branch's Pull Request");
    expect(decl?.category).toBe("Nimbus");
    expect(decl?.icon).toBe("$(checklist)");
    // It reads its target from the watcher, so it needs no row.
    expect(palette.find((m) => m.command === "nimbus.preReview")).toBeUndefined();
    const when = `view == ${VIEW} && viewItem == nimbus.branch.pr`;
    const entries = itemContext.filter((m) => m.command === "nimbus.preReview");
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ when, group: "inline" }),
        expect.objectContaining({ when, group: "navigation" }),
      ]),
    );
    for (const m of [...entries, ...palette.filter((p) => p.command === "nimbus.preReview")]) {
      expect(m.when ?? "").not.toMatch(/Focus/);
    }
  });

  test("thread and Comments rows carry their inline and context actions", () => {
    const entry = (id: string) => itemContext.filter((m) => m.command === id);
    expect(entry("nimbus.branch.markHandled")).toEqual([
      {
        command: "nimbus.branch.markHandled",
        when: `view == ${VIEW} && viewItem =~ /^nimbus\\.branch\\.thread(\\.fixable)?$/`,
        group: "inline",
      },
    ]);
    expect(entry("nimbus.branch.markUnhandled")).toEqual([
      {
        command: "nimbus.branch.markUnhandled",
        when: `view == ${VIEW} && viewItem =~ /^nimbus\\.branch\\.thread\\.handled(\\.fixable)?$/`,
        group: "inline",
      },
    ]);
    expect(entry("nimbus.branch.openOnForge")).toEqual([
      {
        command: "nimbus.branch.openOnForge",
        when: `view == ${VIEW} && viewItem =~ /^nimbus\\.branch\\.thread/`,
        group: "navigation",
      },
    ]);
    // Suggest a fix only where it can act (a line, inside the repository, not a
    // secret file); Draft reply on every thread.
    expect(entry("nimbus.branch.suggestFix")).toEqual([
      {
        command: "nimbus.branch.suggestFix",
        when: `view == ${VIEW} && viewItem =~ /^nimbus\\.branch\\.thread.*\\.fixable$/`,
        group: "navigation",
      },
    ]);
    expect(entry("nimbus.branch.draftReply")).toEqual([
      {
        command: "nimbus.branch.draftReply",
        when: `view == ${VIEW} && viewItem =~ /^nimbus\\.branch\\.thread/`,
        group: "navigation",
      },
    ]);
    expect(entry("nimbus.branch.nextComment")).toEqual([
      {
        command: "nimbus.branch.nextComment",
        when: `view == ${VIEW} && viewItem == nimbus.branch.comments`,
        group: "inline",
      },
    ]);
  });

  test("no Your branch command is bound to a key", () => {
    const bindings = (contributes as { keybindings?: Array<{ command?: string }> }).keybindings;
    expect((bindings ?? []).filter((k) => k.command?.startsWith("nimbus.branch."))).toEqual([]);
  });

  test("the three settings are declared with their defaults", () => {
    expect(configProperties["nimbus.branch.showStatusBarItem"]?.type).toBe("boolean");
    expect(configProperties["nimbus.branch.showStatusBarItem"]?.default).toBe(true);
    expect(configProperties["nimbus.branch.notifyBuildFinished"]?.type).toBe("boolean");
    expect(configProperties["nimbus.branch.notifyBuildFinished"]?.default).toBe(true);
    expect(configProperties["nimbus.branch.forgeHosts"]?.type).toBe("object");
    expect(configProperties["nimbus.branch.forgeHosts"]?.default).toEqual({});
  });
});
