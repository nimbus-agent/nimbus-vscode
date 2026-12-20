import { describe, expect, test } from "vitest";

import { commands, configProperties, contributes, palette } from "./helpers/manifest.js";

const IDS = {
  "nimbus.showOncallNow": "Show Who Is On Call",
  "nimbus.showOncallNowFor": "Show Who Is On Call for…",
  "nimbus.showOncallHandoff": "Show On-call Handoff",
  "nimbus.showOncallHandoffFor": "Show On-call Handoff for…",
} as const;

describe("extension manifest: on call", () => {
  test.each(Object.entries(IDS))("%s is contributed as %s", (id, title) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
  });

  // Each needs no tree row: it reads or prompts for its target, so it stays in
  // the palette with no `when` at all.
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

  test("the chip setting is a boolean, on by default, with its exact description", () => {
    const p = configProperties["nimbus.oncall.showStatusBarItem"];
    expect(p?.type).toBe("boolean");
    expect(p?.default).toBe(true);
    expect(p?.description).toBe(
      "Show who is on call in the status bar, from PagerDuty or Jira Service Management schedules in the local index. Hidden when no schedule is indexed. Click to open the shift handoff.",
    );
  });
});
