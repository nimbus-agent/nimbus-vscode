import { describe, expect, test } from "vitest";

import { commands, itemContext, palette, viewTitle } from "./helpers/manifest.js";

const VIEW = "nimbus.sessionsView";
const ROW = `view == ${VIEW} && viewItem =~ /^nimbusSession/`;

const SESSION_COMMANDS: Array<[string, string, string | undefined]> = [
  ["nimbus.renameSession", "Rename Session…", undefined],
  ["nimbus.pinSession", "Pin Session", "$(pin)"],
  ["nimbus.unpinSession", "Unpin Session", "$(pinned)"],
  ["nimbus.searchInSession", "Search in Session…", undefined],
  ["nimbus.exportSession", "Export Session Transcript", undefined],
  ["nimbus.clearSession", "Clear Session…", undefined],
  ["nimbus.clearAllSessions", "Clear All Sessions…", "$(clear-all)"],
];

describe("extension manifest: session commands", () => {
  test.each(SESSION_COMMANDS)("%s is contributed under the Nimbus category", (id, title, icon) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry, `${id} must be contributed`).toBeDefined();
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
    expect(entry?.icon).toBe(icon);
  });

  test.each(SESSION_COMMANDS)("%s is offered in the palette only while connected", (id) => {
    expect(palette.find((e) => e.command === id)?.when).toBe("nimbus.connected");
  });

  test("pin is inline on an unpinned row, unpin inline on a pinned one", () => {
    expect(itemContext.find((m) => m.command === "nimbus.pinSession")).toEqual({
      command: "nimbus.pinSession",
      when: `view == ${VIEW} && viewItem == nimbusSession`,
      group: "inline",
    });
    expect(itemContext.find((m) => m.command === "nimbus.unpinSession")).toEqual({
      command: "nimbus.unpinSession",
      when: `view == ${VIEW} && viewItem == nimbusSessionPinned`,
      group: "inline",
    });
  });

  test.each([
    "nimbus.renameSession",
    "nimbus.searchInSession",
    "nimbus.exportSession",
    "nimbus.clearSession",
  ])("%s is on every session row's context menu, in a group", (id) => {
    const entry = itemContext.find((m) => m.command === id);
    expect(entry?.when).toBe(ROW);
    expect(entry?.group).toBeDefined();
    expect(entry?.group).not.toBe("inline");
  });

  test("Clear All sits in the view's overflow menu while connected; Refresh stays in navigation", () => {
    expect(viewTitle.find((m) => m.command === "nimbus.clearAllSessions")).toEqual({
      command: "nimbus.clearAllSessions",
      when: `view == ${VIEW} && nimbus.connected`,
      group: "1_sessions",
    });
    expect(viewTitle.find((m) => m.command === "nimbus.refreshSessions")?.group).toBe("navigation");
  });
});
