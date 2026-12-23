import type { PersonView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { SEARCH_LIMIT, searchItems, searchPlaceholder } from "../../src/people/search.js";

const person = (over: Partial<PersonView>): PersonView => ({
  id: "p",
  displayName: "Dana",
  canonicalEmail: "dana@example.com",
  githubLogin: null,
  gitlabLogin: null,
  slackHandle: null,
  linearMemberId: null,
  jiraAccountId: null,
  notionUserId: null,
  bitbucketUuid: null,
  microsoftUserId: null,
  discordUserId: null,
  linked: false,
  metadata: { mail: "meta@example.com" },
  itemCount: 2,
  ...over,
});

const NO_NAME = "A person with no name recorded";

describe("searchItems", () => {
  it("sorts by name, with blank, invisible and e-mail-shaped names last and not shown", () => {
    const items = searchItems([
      person({ displayName: "a@example.com" }),
      person({ displayName: "Zed" }),
      person({ displayName: null }),
      person({ displayName: "\u200b" }),
      person({ displayName: "Ada" }),
    ]);
    expect(items.map((i) => i.label)).toEqual(["Ada", "Zed", NO_NAME, NO_NAME, NO_NAME]);
  });

  it("describes with the handles and the item count", () => {
    const [i] = searchItems([
      person({ githubLogin: "dana", gitlabLogin: "d\nlee", slackHandle: "@dana", itemCount: 1 }),
    ]);
    expect(i?.description).toBe("dana · d lee · @dana · 1 item");
  });

  it("leaves out an address, a blank handle and a bad count, and clamps a long handle", () => {
    const [i] = searchItems([
      person({
        githubLogin: "d @example.com",
        gitlabLogin: "\u200b",
        slackHandle: "x".repeat(60),
        itemCount: -1,
      }),
    ]);
    expect(i?.description).toBe(`${"x".repeat(40)}…`);
  });

  it("draws no icon from Gateway text", () => {
    const [i] = searchItems([person({ displayName: "$(x) Dana", githubLogin: "$(y)" })]);
    expect(i?.label).toBe("\\$(x) Dana");
    expect(i?.description).toBe("\\$(y) · 2 items");
  });

  it("no address reaches a label or description", () => {
    const shown = searchItems([person({})]).map((i) => [i.label, i.description]);
    expect(JSON.stringify(shown)).not.toContain("example.com");
  });
});

describe("searchPlaceholder", () => {
  it("says so only when the results may be cut", () => {
    expect(searchPlaceholder(SEARCH_LIMIT)).toContain("The first 25 matches");
    expect(searchPlaceholder(SEARCH_LIMIT - 1)).toBe("Pick a person");
  });
});
