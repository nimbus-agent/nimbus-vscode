// A URL the index does not have, and a pull request number.

import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import {
  createOpenReference,
  type OpenReferenceDeps,
  type ReferenceClient,
} from "../../src/reference-commands.js";
import {
  editor,
  fakeClient,
  foundUrl,
  GITHUB,
  harness,
  URL,
  urlEditor,
} from "./helpers/reference-commands-harness.js";

const NOT_INDEXED = "That item isn't in the local index.";
const FETCH_NOTE =
  "Fetching asks the service for this one item; the Gateway records it in the egress ledger.";
const GITLAB = { service: "gitlab", host: "gitlab.com", repo: "g/sub/r" };

describe("Open Referenced Item: a URL not in the index", () => {
  const notIndexed = (fetchable: boolean) =>
    vi.fn(async () => ({
      found: false as const,
      reason: "not_indexed" as const,
      service: "github",
      fetchable,
    }));

  test("not fetchable offers Open in Browser", async () => {
    const client = fakeClient({ itemsResolveUrl: notIndexed(false) });
    const h = harness({ client, editor: urlEditor(), infoClicks: ["Open in Browser"] });
    await h.run();
    expect(h.info).toEqual([{ msg: NOT_INDEXED, items: ["Open in Browser"] }]);
    expect(h.opened).toEqual([URL]);
    expect(client.itemsFetch).not.toHaveBeenCalled();
  });

  test("unresolvable_url offers Open in Browser even when fetchable", async () => {
    const client = fakeClient({
      itemsResolveUrl: vi.fn(async () => ({
        found: false as const,
        reason: "unresolvable_url" as const,
        service: null,
        fetchable: true,
      })),
    });
    const h = harness({ client, editor: urlEditor() });
    await h.run();
    expect(h.info).toEqual([{ msg: NOT_INDEXED, items: ["Open in Browser"] }]);
  });

  test("fetchable offers Fetch It Now and says the fetch is ledgered", async () => {
    const client = fakeClient({ itemsResolveUrl: notIndexed(true) });
    const h = harness({ client, editor: urlEditor() });
    await h.run();
    expect(h.info).toEqual([{ msg: `${NOT_INDEXED} ${FETCH_NOTE}`, items: ["Fetch It Now"] }]);
    expect(client.itemsFetch).not.toHaveBeenCalled();
  });

  test("Fetch It Now: indexed, then found, opens", async () => {
    const resolve = vi
      .fn()
      .mockImplementationOnce(notIndexed(true))
      .mockImplementationOnce(foundUrl(URL));
    const client = fakeClient({
      itemsResolveUrl: resolve as ReferenceClient["itemsResolveUrl"],
      itemsFetch: vi.fn(async () => ({ status: "indexed" as const, itemId: "i1" })),
    });
    const h = harness({ client, editor: urlEditor(), infoClicks: ["Fetch It Now"] });
    await h.run();
    expect(h.progress).toEqual(["Fetching…"]);
    expect(client.itemsFetch).toHaveBeenCalledWith(URL);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(h.opened).toEqual([URL]);
  });

  test("Fetch It Now: indexed, still not found, falls back to Open in Browser", async () => {
    const client = fakeClient({
      itemsResolveUrl: notIndexed(true),
      itemsFetch: vi.fn(async () => ({ status: "indexed" as const, itemId: "i1" })),
    });
    const h = harness({
      client,
      editor: urlEditor(),
      infoClicks: ["Fetch It Now", "Open in Browser"],
    });
    await h.run();
    expect(h.info.at(-1)).toEqual({ msg: NOT_INDEXED, items: ["Open in Browser"] });
    expect(h.opened).toEqual([URL]);
  });

  test("Fetch It Now: not_found is one plain sentence", async () => {
    const client = fakeClient({
      itemsResolveUrl: notIndexed(true),
      itemsFetch: vi.fn(async () => ({ status: "not_found" as const, reason: "absent" as const })),
    });
    const h = harness({ client, editor: urlEditor(), infoClicks: ["Fetch It Now"] });
    await h.run();
    expect(h.info).toHaveLength(2);
    const last = h.info[1];
    expect(last?.items).toEqual([]);
    expect(last?.msg.match(/\.\s/g)).toBeNull();
    expect(last?.msg.endsWith(".")).toBe(true);
    expect(h.opened).toEqual([]);
  });

  test("Fetch It Now: a forbidden client shows the Gateway's message", async () => {
    const client = fakeClient({
      itemsResolveUrl: notIndexed(true),
      itemsFetch: vi.fn(async () => {
        throw new JsonRpcError(
          "ERR_ITEMS_FETCH_FORBIDDEN_CLIENT: this connection may not fetch",
          -32010,
          undefined,
        );
      }),
    });
    const h = harness({ client, editor: urlEditor(), infoClicks: ["Fetch It Now"] });
    await h.run();
    expect(h.warn).toEqual([
      "Nimbus: couldn't fetch that item: ERR_ITEMS_FETCH_FORBIDDEN_CLIENT: this connection may not fetch.",
    ]);
    expect(h.transport).toEqual([]);
  });

  test("Fetch It Now after a disconnect says not connected", async () => {
    const client = fakeClient({ itemsResolveUrl: notIndexed(true) });
    let calls = 0;
    const warn: string[] = [];
    // The client is gone by the time Fetch It Now is clicked.
    const run = createOpenReference({
      window: {
        showInformationMessage: async () => "Fetch It Now",
        showWarningMessage: async (m: string) => {
          warn.push(m);
          return undefined;
        },
        showQuickPick: (async () => undefined) as OpenReferenceDeps["window"]["showQuickPick"],
        withProgress: (async () => undefined) as OpenReferenceDeps["window"]["withProgress"],
      },
      activeEditor: urlEditor,
      client: () => {
        calls += 1;
        return calls === 1 ? client : undefined;
      },
      forgeFor: async () => undefined,
      openExternalUrl: async () => undefined,
      noteTransportFailure: () => undefined,
      log: {
        error: () => undefined,
        warn: () => undefined,
        info: () => undefined,
        debug: () => undefined,
      },
    });
    await run();
    expect(warn).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(client.itemsFetch).not.toHaveBeenCalled();
  });
});

describe("Open Referenced Item: a pull request number", () => {
  const prFound = vi.fn(async () => ({
    found: true as const,
    match: {
      id: "p1",
      service: "github",
      type: "pr",
      title: "PR",
      url: "https://github.com/o/r/pull/12",
      modified_at: 1,
    },
    candidates: [],
  }));

  test("#n on GitHub resolves against the remote's repo and opens", async () => {
    const client = fakeClient({ itemsResolveRef: prFound });
    const h = harness({
      client,
      editor: editor({ line: "// see #12", character: 8 }),
      forge: GITHUB,
    });
    await h.run();
    expect(h.forgeFor).toHaveBeenCalledWith("/repo/a.ts");
    expect(client.itemsResolveRef).toHaveBeenCalledWith({
      number: 12,
      service: "github",
      repo: "o/r",
      type: "pr",
    });
    expect(h.opened).toEqual(["https://github.com/o/r/pull/12"]);
  });

  test("a found PR with no link opens the forge URL the reference names", async () => {
    // Gateway 12.7.4 holds placeholder PRs: title "PR #172", url null.
    const client = fakeClient({
      itemsResolveRef: vi.fn(async () => ({
        found: true as const,
        match: {
          id: "p",
          service: "github",
          type: "pr",
          title: "PR #172",
          url: null,
          modified_at: 1,
        },
        candidates: [],
      })),
    });
    const h = harness({
      client,
      editor: editor({ line: "// see #172", character: 8 }),
      forge: GITHUB,
    });
    await h.run();
    expect(h.info).toEqual([]);
    expect(h.opened).toEqual(["https://github.com/o/r/pull/172"]);
  });

  test("a linkless PR from a cross-repo reference opens that repo's page", async () => {
    const client = fakeClient({
      itemsResolveRef: vi.fn(async () => ({
        found: true as const,
        match: {
          id: "p",
          service: "github",
          type: "pr",
          title: "PR #3",
          url: null,
          modified_at: 1,
        },
        candidates: [],
      })),
    });
    const h = harness({
      client,
      editor: editor({ line: "// see other/thing#3", character: 10 }),
      forge: GITHUB,
    });
    await h.run();
    expect(h.opened).toEqual(["https://github.com/other/thing/pull/3"]);
  });

  test("not found on GitLab says merge request !n, and offers its page", async () => {
    const h = harness({
      editor: editor({ line: "// Fixed in !12 last week.", character: 12 }),
      forge: GITLAB,
      infoClicks: ["Open in Browser"],
    });
    await h.run();
    expect(h.info).toEqual([
      { msg: "No merge request !12 in the local index for g/sub/r.", items: ["Open in Browser"] },
    ]);
    expect(h.opened).toEqual(["https://gitlab.com/g/sub/r/-/merge_requests/12"]);
  });

  test("not found names the repo and offers the forge URL", async () => {
    const h = harness({
      editor: editor({ line: "Refs: GH-7", character: 7 }),
      forge: GITHUB,
      infoClicks: ["Open in Browser"],
    });
    await h.run();
    expect(h.info).toEqual([
      { msg: "No pull request #7 in the local index for o/r.", items: ["Open in Browser"] },
    ]);
    expect(h.opened).toEqual(["https://github.com/o/r/pull/7"]);
  });

  test("a cross-repo reference uses its own repo everywhere", async () => {
    const client = fakeClient();
    const h = harness({
      client,
      editor: editor({ line: "// see other/thing#3", character: 10 }),
      forge: GITHUB,
      infoClicks: ["Open in Browser"],
    });
    await h.run();
    expect(client.itemsResolveRef).toHaveBeenCalledWith({
      number: 3,
      service: "github",
      repo: "other/thing",
      type: "pr",
    });
    expect(h.info[0]?.msg).toBe("No pull request #3 in the local index for other/thing.");
    expect(h.opened).toEqual(["https://github.com/other/thing/pull/3"]);
  });

  test("!n on GitLab resolves as a merge request", async () => {
    const client = fakeClient();
    const h = harness({
      client,
      editor: editor({ line: "// see !5", character: 7 }),
      forge: GITLAB,
      infoClicks: ["Open in Browser"],
    });
    await h.run();
    expect(client.itemsResolveRef).toHaveBeenCalledWith({
      number: 5,
      service: "gitlab",
      repo: "g/sub/r",
      type: "pr",
    });
    expect(h.opened).toEqual(["https://gitlab.com/g/sub/r/-/merge_requests/5"]);
  });
});
