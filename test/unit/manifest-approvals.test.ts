import { describe, expect, test } from "vitest";

import { commands, configProperties, contributes, palette } from "./helpers/manifest.js";

const IDS = {
  "nimbus.showApprovals": "Show Waiting Approvals",
  "nimbus.toggleApprovalNotifications": "Toggle Approval Notifications",
} as const;

describe("extension manifest: approvals", () => {
  test.each(Object.entries(IDS))("%s is contributed as %s", (id, title) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
  });

  // Neither needs a tree row, so both stay in the palette with no `when`.
  test.each(Object.keys(IDS))("%s has no commandPalette entry hiding or gating it", (id) => {
    expect(palette.find((e) => e.command === id)).toBeUndefined();
  });

  test.each(Object.keys(IDS))("%s carries no *Focus clause in any menu", (id) => {
    for (const [, entries] of Object.entries(contributes.menus ?? {})) {
      for (const e of entries ?? []) {
        if (e.command === id) expect(e.when ?? "").not.toMatch(/Focus/);
      }
    }
  });

  test.each(["nimbus.approvals.showStatusBarItem", "nimbus.approvals.notify"])(
    "%s is a boolean, on by default, and described",
    (key) => {
      const p = configProperties[key];
      expect(p?.type).toBe("boolean");
      expect(p?.default).toBe(true);
      expect(p?.description ?? "").not.toBe("");
    },
  );
});
