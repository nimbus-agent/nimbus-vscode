import { describe, expect, test } from "vitest";

import {
  buildAskPrompt,
  buildIndexMetadataBlock,
  buildIndexRows,
  groupByService,
  type IndexItem,
  iconForItemType,
  iconForService,
  indexToTree,
  isFiltered,
  labelForService,
  parseIndexRow,
  toIndexQuery,
} from "../../src/sidebar/index.js";

describe("parseIndexRow", () => {
  test("reads NimbusItem fields and derives updatedMs from modifiedAt", () => {
    const item = parseIndexRow({
      id: "i1",
      name: "Report",
      service: "gdrive",
      itemType: "file",
      url: "https://x/y",
      createdAt: 100,
      modifiedAt: 200,
    });
    expect(item).toEqual({
      id: "i1",
      name: "Report",
      service: "gdrive",
      itemType: "file",
      url: "https://x/y",
      updatedMs: 200,
    });
  });

  test("falls back to createdAt when modifiedAt is absent", () => {
    expect(parseIndexRow({ id: "i", createdAt: 5 })?.updatedMs).toBe(5);
  });

  test("name falls back to id; an unknown itemType is preserved, not dropped", () => {
    const item = parseIndexRow({ id: "i2", itemType: "wormhole" });
    expect(item?.name).toBe("i2");
    // Was: expect(item?.itemType).toBeUndefined() — that assertion encoded the
    // bug. The vocabulary is open; dropping an unrecognised type is data loss.
    expect(item?.itemType).toBe("wormhole");
  });

  test("keeps an ops item type", () => {
    const item = parseIndexRow({
      id: "run-1",
      service: "github",
      itemType: "ci_run",
      name: "nightly build",
      modifiedAt: 1_700_000_000_000,
    });
    expect(item?.itemType).toBe("ci_run");
    expect(item?.updatedMs).toBe(1_700_000_000_000);
  });

  test("keeps an item type this extension build does not know", () => {
    const item = parseIndexRow({
      id: "x1",
      service: "x",
      itemType: "dora_metric",
      name: "n",
    });
    expect(item?.itemType).toBe("dora_metric");
  });

  test("prefers the composite indexPrimaryKey for identity when present", () => {
    const item = parseIndexRow({
      id: "run-1",
      indexPrimaryKey: "github:run-1",
      service: "github",
      itemType: "ci_run",
      name: "nightly build",
    });
    expect(item?.id).toBe("github:run-1");
  });

  test("returns undefined without a usable id or for a non-object", () => {
    expect(parseIndexRow({ name: "no id" })).toBeUndefined();
    expect(parseIndexRow(null)).toBeUndefined();
    expect(parseIndexRow("nope")).toBeUndefined();
  });
});

describe("groupByService", () => {
  const items: IndexItem[] = [
    { id: "a", name: "A", service: "slack", updatedMs: 1 },
    { id: "b", name: "B", service: "gdrive", updatedMs: 3 },
    { id: "c", name: "C", service: "gdrive", updatedMs: 2 },
    { id: "d", name: "D", service: "" },
  ];

  test("groups by service, sorts groups alphabetically, items newest-first", () => {
    const groups = groupByService(items);
    expect(groups.map((g) => g.service)).toEqual(["(unknown)", "gdrive", "slack"]);
    const gdrive = groups.find((g) => g.service === "gdrive");
    expect(gdrive?.items.map((i) => i.id)).toEqual(["b", "c"]);
  });

  test("empty input yields no groups", () => {
    expect(groupByService([])).toEqual([]);
  });
});

describe("iconForItemType", () => {
  test("maps the emitted types and falls back without claiming a type", () => {
    expect(iconForItemType("email")).toBe("mail");
    expect(iconForItemType("event")).toBe("calendar");
    expect(iconForItemType("photo")).toBe("device-camera");
    expect(iconForItemType("folder")).toBe("folder");
    expect(iconForItemType("ci_run")).toBe("play-circle");
    expect(iconForItemType("pr")).toBe("git-pull-request");
  });

  test("falls back without claiming the item is a file", () => {
    expect(iconForItemType("ci_run")).toBe("play-circle");
    expect(iconForItemType("totally_new_type")).toBe("symbol-misc");
    expect(iconForItemType(undefined)).toBe("symbol-misc");
    // The fallback must never be a real item type's icon.
    expect(iconForItemType("totally_new_type")).not.toBe("file");
    expect(iconForItemType("totally_new_type")).not.toBe("folder");
  });
});

describe("labelForService / iconForService", () => {
  test("brand-cases known services with a matching codicon", () => {
    expect(labelForService("github")).toBe("GitHub");
    expect(iconForService("github")).toBe("github");
    expect(labelForService("local_files")).toBe("Local Workspace");
    expect(iconForService("slack")).toBe("comment-discussion");
  });

  test("prettifies unknown services and falls back to the folder icon", () => {
    expect(labelForService("custom_source")).toBe("Custom Source");
    expect(iconForService("custom_source")).toBe("folder");
  });

  test("passes the (unknown) sentinel through verbatim", () => {
    expect(labelForService("(unknown)")).toBe("(unknown)");
    expect(iconForService("(unknown)")).toBe("folder");
  });
});

describe("indexToTree", () => {
  test("service rows are collapsible parents with counts; items carry open command only with a url", () => {
    const tree = indexToTree(
      groupByService([
        { id: "a", name: "Has URL", service: "slack", itemType: "email", url: "https://x" },
        { id: "b", name: "No URL", service: "slack" },
      ]),
    );
    expect(tree).toHaveLength(1);
    const parent = tree[0];
    expect(parent?.label).toBe("Slack");
    expect(parent?.iconId).toBe("comment-discussion");
    expect(parent?.description).toBe("2");
    expect(parent?.children).toHaveLength(2);

    const withUrl = parent?.children?.find((c) => c.label === "Has URL");
    expect(withUrl?.contextValue).toBe("nimbusIndexItem");
    expect(withUrl?.description).toBe("email");
    expect(withUrl?.command?.command).toBe("nimbus.openIndexItem");
    expect(withUrl?.iconId).toBe("mail");
    expect(withUrl?.payload).toMatchObject({ id: "a", service: "slack", url: "https://x" });

    const noUrl = parent?.children?.find((c) => c.label === "No URL");
    expect(noUrl?.command).toBeUndefined();
    expect(noUrl?.contextValue).toBe("nimbusIndexItem");
  });
});

describe("buildAskPrompt", () => {
  test("includes name/service/type and url when present", () => {
    const prompt = buildAskPrompt({
      id: "i",
      name: "Q3 Deck",
      service: "gdrive",
      itemType: "file",
      url: "https://x",
    });
    expect(prompt).toContain("- Name: Q3 Deck");
    expect(prompt).toContain("- Service: gdrive");
    expect(prompt).toContain("- Type: file");
    expect(prompt).toContain("- URL: https://x");
  });

  test("omits the URL line and shows unknown type/service when absent", () => {
    const prompt = buildAskPrompt({ id: "i", name: "x", service: "" });
    expect(prompt).not.toContain("- URL:");
    expect(prompt).toContain("- Type: unknown");
    expect(prompt).toContain("- Service: unknown");
  });
});

describe("buildIndexMetadataBlock", () => {
  test("includes name/service/type and url when present, with no instruction", () => {
    const block = buildIndexMetadataBlock({
      id: "i",
      name: "Q3 Deck",
      service: "gdrive",
      itemType: "file",
      url: "https://x",
    });
    expect(block).toContain("Name: Q3 Deck");
    expect(block).toContain("Service: gdrive");
    expect(block).toContain("Type: file");
    expect(block).toContain("URL: https://x");
  });

  test("omits the URL line and shows unknown type/service when absent", () => {
    const block = buildIndexMetadataBlock({ id: "i", name: "x", service: "" });
    expect(block).not.toContain("URL:");
    expect(block).toContain("Type: unknown");
    expect(block).toContain("Service: unknown");
  });

  // The entire point of this helper versus buildAskPrompt: it carries no
  // instruction. It is prepended AHEAD of the user's own typed question by
  // the attachment assembler, and the attachment design requires the user's
  // text to read last, as the instruction — an imperative here would upstage it.
  test("carries no imperative — unlike buildAskPrompt, which is written to seed a fresh turn on its own", () => {
    const item: IndexItem = { id: "i", name: "Q3 Deck", service: "gdrive" };
    expect(buildIndexMetadataBlock(item)).not.toContain("Tell me about");
    expect(buildAskPrompt(item)).toContain("Tell me about this indexed item:");
  });
});

describe("toIndexQuery / isFiltered", () => {
  const now = 1_700_000_000_000;
  test("maps tokens, ignores free text, leaves absent keys absent", () => {
    expect(toIndexQuery("service:github type:pr since:7d foo", now)).toEqual({
      services: ["github"],
      types: ["pr"],
      sinceMs: now - 7 * 864e5,
    });
    expect(toIndexQuery("foo", now)).toEqual({});
    expect("untilMs" in toIndexQuery("service:github", now)).toBe(false);
  });
  test("isFiltered is true only for a recognised filter", () => {
    expect(isFiltered("service:github", now)).toBe(true);
    expect(isFiltered("foo since:7x", now)).toBe(false);
    expect(isFiltered("", now)).toBe(false);
  });
});

describe("indexToTree ids", () => {
  test("groups and leaves carry stable ids", () => {
    const tree = indexToTree(groupByService([{ id: "a", name: "A", service: "slack" }]));
    expect(tree[0]?.id).toBe("index:svc:slack");
    expect(tree[0]?.children?.[0]?.id).toBe("index:item:a");
  });
});

describe("buildIndexRows", () => {
  const now = 1_700_000_000_000;
  const groups = groupByService([{ id: "a", name: "A", service: "slack" }]);
  const base = {
    tokens: "",
    now,
    groups,
    loadedCount: 1,
    more: "none" as const,
    truncatedOldGateway: undefined,
    error: undefined,
  };
  test("no filter row when unfiltered; groups only", () => {
    const rows = buildIndexRows(base);
    expect(rows.map((r) => r.id)).toEqual(["index:svc:slack"]);
  });
  test("filter row first when filtered", () => {
    const rows = buildIndexRows({ ...base, tokens: "service:slack" });
    expect(rows[0]).toMatchObject({
      label: "Filtered: service slack",
      description: "change…",
      iconId: "filter",
      tooltip: "Change the filter, or clear it from the view's title bar",
    });
    expect(rows[0]?.command?.command).toBe("nimbus.filterIndex");
    expect(rows).toHaveLength(2);
  });
  test("load more, loading and retry rows", () => {
    const more = buildIndexRows({ ...base, loadedCount: 100, more: "more" }).at(-1);
    expect(more).toMatchObject({
      label: "Load more",
      description: "100 loaded",
      iconId: "ellipsis",
    });
    expect(more?.command?.command).toBe("nimbus.indexLoadMore");
    expect(buildIndexRows({ ...base, more: "loading" }).at(-1)?.label).toBe("Loading more…");
    const retry = buildIndexRows({ ...base, more: { error: "boom" } }).at(-1);
    expect(retry).toMatchObject({
      label: "Couldn't load more — click to retry",
      iconId: "warning",
      tooltip: "boom",
    });
    expect(retry?.command?.command).toBe("nimbus.indexLoadMore");
    expect(more?.id).toBe("index:more");
    expect(retry?.id).toBe("index:more");
    expect(buildIndexRows({ ...base, more: "loading" }).at(-1)?.id).toBe("index:more");
  });
  test("older-gateway note", () => {
    const note = buildIndexRows({ ...base, truncatedOldGateway: { limit: 100 } }).at(-1);
    expect(note).toMatchObject({
      label: "Showing the first 100 items",
      iconId: "info",
      tooltip: "This Gateway doesn't page index results; Nimbus 12.3.0 or later does.",
    });
  });
  test("empty wording", () => {
    expect(buildIndexRows({ ...base, groups: [], loadedCount: 0 }).map((r) => r.label)).toEqual([
      "No indexed items yet",
    ]);
    expect(
      buildIndexRows({ ...base, groups: [], loadedCount: 0, tokens: "type:pr" }).map(
        (r) => r.label,
      ),
    ).toEqual(["Filtered: type pr", "No indexed items match this filter"]);
  });
  test("page-one error keeps the filter row", () => {
    const rows = buildIndexRows({
      ...base,
      groups: [],
      loadedCount: 0,
      tokens: "type:pr",
      error: "down",
    });
    expect(rows.map((r) => r.label)).toEqual(["Filtered: type pr", "Failed to load index"]);
    expect(rows[1]).toMatchObject({ tooltip: "down", iconId: "error" });
    expect(rows[1]?.command).toEqual({ command: "nimbus.refreshIndex", title: "Retry" });
    expect(buildIndexRows({ ...base, groups: [], error: "x" }).map((r) => r.label)).toEqual([
      "Failed to load index",
    ]);
  });
  test("no label contains a codicon escape", () => {
    const all = [
      buildIndexRows({
        ...base,
        tokens: "type:pr",
        more: "more",
        truncatedOldGateway: { limit: 1 },
      }),
      buildIndexRows({ ...base, more: "loading" }),
      buildIndexRows({ ...base, more: { error: "e" } }),
    ].flat();
    for (const r of all) expect(r.label).not.toContain("$(");
  });
});
