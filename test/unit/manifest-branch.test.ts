import { describe, expect, test } from "vitest";

import {
  commands,
  configProperties,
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

// Each takes a third-party argument (a url, a path) that only a row carries.
const HIDDEN = ["nimbus.branch.openUrl", "nimbus.branch.openComment"];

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

  test("the three settings are declared with their defaults", () => {
    expect(configProperties["nimbus.branch.showStatusBarItem"]?.type).toBe("boolean");
    expect(configProperties["nimbus.branch.showStatusBarItem"]?.default).toBe(true);
    expect(configProperties["nimbus.branch.notifyBuildFinished"]?.type).toBe("boolean");
    expect(configProperties["nimbus.branch.notifyBuildFinished"]?.default).toBe(true);
    expect(configProperties["nimbus.branch.forgeHosts"]?.type).toBe("object");
    expect(configProperties["nimbus.branch.forgeHosts"]?.default).toEqual({});
  });
});
