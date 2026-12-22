import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";
import {
  editor,
  fakeClient,
  foundUrl,
  GITHUB,
  harness,
  URL,
  urlEditor,
} from "./helpers/reference-commands-harness.js";

const NO_REF =
  "Put the cursor on a link or a pull request reference (#123, GH-123, owner/repo#123, or !123 on GitLab).";
const NO_REMOTE =
  "That looks like a pull request reference, but this file's repository has no GitHub or GitLab remote Nimbus recognises.";
const NOT_WEB = "That item's link isn't a web address, so it wasn't opened.";
const TOO_MANY = "Too many matches in the local index — narrow the reference.";
const MORE = "More matches than shown — narrow the reference.";

describe("Open Referenced Item: preconditions", () => {
  test("not connected says so and reads nothing", async () => {
    const h = harness({ client: undefined, editor: urlEditor() });
    await h.run();
    expect(h.warn).toEqual(["Nimbus: not connected to the Gateway."]);
    expect(h.forgeFor).not.toHaveBeenCalled();
  });

  test("no active editor gives the no-reference copy", async () => {
    const h = harness({ editor: undefined });
    await h.run();
    expect(h.info.map((i) => i.msg)).toEqual([NO_REF]);
  });

  test("nothing at the cursor gives the no-reference copy", async () => {
    const h = harness({ editor: editor({ line: "const x = 1;", character: 3 }), forge: GITHUB });
    await h.run();
    expect(h.info.map((i) => i.msg)).toEqual([NO_REF]);
  });

  test("a multi-line selection gives the no-reference copy", async () => {
    const h = harness({ editor: editor({ line: "x", selection: "#12\n#13" }), forge: GITHUB });
    await h.run();
    expect(h.info.map((i) => i.msg)).toEqual([NO_REF]);
  });

  test("a numeric reference with no forge remote gives the no-remote copy", async () => {
    const client = fakeClient();
    const h = harness({ client, editor: editor({ line: "// see #12", character: 8 }) });
    await h.run();
    expect(h.info.map((i) => i.msg)).toEqual([NO_REMOTE]);
    expect(client.itemsResolveRef).not.toHaveBeenCalled();
  });

  test("a Bitbucket remote is no recognised forge for a number", async () => {
    const h = harness({
      editor: editor({ line: "// see #12", character: 8 }),
      forge: { service: "bitbucket", host: "bitbucket.org", repo: "o/r" },
    });
    await h.run();
    expect(h.info.map((i) => i.msg)).toEqual([NO_REMOTE]);
  });

  test("a non-file document asks for no forge", async () => {
    const h = harness({
      editor: editor({ line: "// see #12", character: 8, scheme: "untitled" }),
      forge: GITHUB,
    });
    await h.run();
    expect(h.forgeFor).not.toHaveBeenCalled();
    expect(h.info.map((i) => i.msg)).toEqual([NO_REMOTE]);
  });
});

describe("Open Referenced Item: a found item", () => {
  test("an https URL opens, canonicalised", async () => {
    const client = fakeClient({
      itemsResolveUrl: vi.fn(foundUrl("https://github.com/o/r/pull/142")),
    });
    const h = harness({ client, editor: urlEditor() });
    await h.run();
    expect(client.itemsResolveUrl).toHaveBeenCalledWith(URL);
    expect(h.opened).toEqual([URL]);
  });

  test("a selection is parsed as a whole", async () => {
    const client = fakeClient({ itemsResolveUrl: vi.fn(foundUrl(URL)) });
    const h = harness({ client, editor: editor({ line: "x", selection: `  ${URL}  ` }) });
    await h.run();
    expect(client.itemsResolveUrl).toHaveBeenCalledWith(URL);
    expect(h.opened).toEqual([URL]);
  });

  test.each([
    ["file:", "file:///etc/passwd"],
    ["vscode:", "vscode://ms-vscode.something/run"],
    ["schemeless", "github.com/o/r/pull/142"],
  ])("a %s item URL is refused with the warning", async (_name, url) => {
    const client = fakeClient({ itemsResolveUrl: vi.fn(foundUrl(url)) });
    const h = harness({ client, editor: urlEditor() });
    await h.run();
    expect(h.opened).toEqual([]);
    expect(h.warn).toEqual([NOT_WEB]);
  });

  test("an item with no URL names its title and service", async () => {
    const client = fakeClient({ itemsResolveUrl: vi.fn(foundUrl(null)) });
    const h = harness({ client, editor: urlEditor() });
    await h.run();
    expect(h.opened).toEqual([]);
    expect(h.info).toHaveLength(1);
    expect(h.info[0]?.msg).toContain("Fix it");
    expect(h.info[0]?.msg).toContain("github");
  });
});

describe("Open Referenced Item: ambiguous", () => {
  const cand = (id: string, url: string | null) => ({
    id,
    service: "github",
    type: "pr",
    title: `T${id}`,
    url,
  });

  test("candidates go to a Quick Pick, and the pick opens", async () => {
    const client = fakeClient({
      itemsResolveUrl: vi.fn(async () => ({
        found: false as const,
        reason: "ambiguous" as const,
        service: "github",
        fetchable: false,
        candidates: [cand("1", "https://a.example/1"), cand("2", "https://a.example/2")],
        truncated: false,
      })),
    });
    const h = harness({
      client,
      editor: urlEditor(),
      pick: (items) => items[1],
    });
    await h.run();
    expect(h.picks[0]?.map((i) => i.label)).toEqual(["T1 · github · pr", "T2 · github · pr"]);
    expect(h.opened).toEqual(["https://a.example/2"]);
  });

  test("a picked candidate goes through the same URL check", async () => {
    const client = fakeClient({
      itemsResolveUrl: vi.fn(async () => ({
        found: false as const,
        reason: "ambiguous" as const,
        service: "github",
        fetchable: false,
        candidates: [cand("1", "file:///x")],
        truncated: false,
      })),
    });
    const h = harness({ client, editor: urlEditor(), pick: (items) => items[0] });
    await h.run();
    expect(h.opened).toEqual([]);
    expect(h.warn).toEqual([NOT_WEB]);
  });

  test("truncated candidates add a non-selectable row", async () => {
    const client = fakeClient({
      itemsResolveUrl: vi.fn(async () => ({
        found: false as const,
        reason: "ambiguous" as const,
        service: "github",
        fetchable: false,
        candidates: [cand("1", "https://a.example/1")],
        truncated: true,
      })),
    });
    const h = harness({ client, editor: urlEditor() });
    await h.run();
    const last = h.picks[0]?.at(-1);
    expect(last).toEqual(expect.objectContaining({ label: MORE, kind: -1 }));
    expect(h.opened).toEqual([]);
  });

  test("no candidates gives the too-many message with Open in Browser", async () => {
    const client = fakeClient({
      itemsResolveUrl: vi.fn(async () => ({
        found: false as const,
        reason: "ambiguous" as const,
        service: "github",
        fetchable: true,
        candidates: [],
        truncated: true,
      })),
    });
    const h = harness({ client, editor: urlEditor(), infoClicks: ["Open in Browser"] });
    await h.run();
    expect(h.picks).toEqual([]);
    expect(h.info).toEqual([{ msg: TOO_MANY, items: ["Open in Browser"] }]);
    expect(h.opened).toEqual([URL]);
  });
});

describe("Open Referenced Item: errors", () => {
  test("-32601 says the Gateway can't, and is no transport failure", async () => {
    const client = fakeClient({
      itemsResolveUrl: vi.fn(async () => {
        throw new JsonRpcError("Method not found", -32601, undefined);
      }),
    });
    const h = harness({ client, editor: urlEditor() });
    await h.run();
    expect([...h.info.map((i) => i.msg), ...h.warn]).toEqual([
      "Nimbus: this Gateway can't open that reference — update Nimbus.",
    ]);
    expect(h.transport).toEqual([]);
    expect(h.logWarn).toEqual([]);
  });

  test("a transport failure is noted, logged and reported", async () => {
    const err = new Error("socket closed");
    const client = fakeClient({
      itemsResolveRef: vi.fn(async () => {
        throw err;
      }),
    });
    const h = harness({
      client,
      editor: editor({ line: "// see #12", character: 8 }),
      forge: GITHUB,
    });
    await h.run();
    expect(h.warn).toEqual(["Nimbus: couldn't open that reference: socket closed."]);
    expect(h.transport).toEqual([err]);
    expect(h.logWarn).toHaveLength(1);
  });
});
