import { describe, expect, test } from "vitest";

import { commands, palette, viewTitle } from "./helpers/manifest.js";

const VIEW = "nimbus.indexView";
const FILTER = "nimbus.filterIndex";
const CLEAR = "nimbus.clearIndexFilter";
const MORE = "nimbus.indexLoadMore";
const REFRESH = "nimbus.refreshIndex";

describe("extension manifest: index filters and paging", () => {
  test.each([
    [FILTER, "Filter Index…", "$(filter)"],
    [CLEAR, "Clear Index Filter", "$(clear-all)"],
    [MORE, "Load More Index Items", undefined],
  ])("%s is contributed under the Nimbus category", (id, title, icon) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry, `${id} must be contributed`).toBeDefined();
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
    expect(entry?.icon).toBe(icon);
  });

  test("the title bar reads Filter, Clear, Refresh — Clear only while filtered", () => {
    const entry = (id: string) => viewTitle.find((m) => m.command === id);
    expect(entry(FILTER)).toEqual({
      command: FILTER,
      when: `view == ${VIEW}`,
      group: "navigation@1",
    });
    expect(entry(CLEAR)).toEqual({
      command: CLEAR,
      when: `view == ${VIEW} && nimbus.indexFiltered`,
      group: "navigation@2",
    });
    expect(entry(REFRESH)).toEqual({
      command: REFRESH,
      when: `view == ${VIEW}`,
      group: "navigation@3",
    });
    expect(entry(MORE)).toBeUndefined();
  });

  test.each([
    [FILTER, "nimbus.connected"],
    [CLEAR, "nimbus.indexFiltered"],
    [MORE, "nimbus.indexHasMore"],
  ])("%s is offered in the palette when %s", (id, when) => {
    expect(palette.find((e) => e.command === id)?.when).toBe(when);
  });
});
