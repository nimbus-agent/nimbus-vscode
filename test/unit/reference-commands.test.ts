import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, test, vi } from "vitest";

import {
  createOpenReference,
  type OpenReferenceDeps,
  type ReferenceClient,
} from "../../src/reference-commands.js";
import type { TextEditorLike } from "../../src/vscode-shim.js";

const NO_REF =
  "Put the cursor on a link or a pull request reference (#123, GH-123, owner/repo#123, or !123 on GitLab).";
const NO_REMOTE =
  "That looks like a pull request reference, but this file's repository has no GitHub or GitLab remote Nimbus recognises.";
const NOT_WEB = "That item's link isn't a web address, so it wasn't opened.";
const NOT_INDEXED = "That item isn't in the local index.";
const FETCH_NOTE =
  "Fetching asks the service for this one item; the Gateway records it in the egress ledger.";
const TOO_MANY = "Too many matches in the local index — narrow the reference.";
const MORE = "More matches than shown — narrow the reference.";

const GITHUB = { service: "github", host: "github.com", repo: "o/r" };
const GITLAB = { service: "gitlab", host: "gitlab.com", repo: "g/sub/r" };

function editor(opts: {
  line: string;
  character?: number;
  selection?: string;
  languageId?: string;
  scheme?: string;
  fileName?: string;
}): TextEditorLike {
  return {
    document: {
      getText: (range?: unknown) => (range === undefined ? opts.line : (opts.selection ?? "")),
      fileName: opts.fileName ?? "/repo/a.ts",
      languageId: opts.languageId ?? "typescript",
      uri: { scheme: opts.scheme ?? "file" },
      lineAt: (line: number) => ({ text: line === 0 ? opts.line : "" }),
    },
    selection: {
      isEmpty: opts.selection === undefined,
      active: { line: 0, character: opts.character ?? 0 },
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    },
  };
}

function fakeClient(over: Partial<ReferenceClient> = {}): ReferenceClient {
  return {
    itemsResolveUrl: vi.fn(async () => ({
      found: false as const,
      reason: "not_indexed" as const,
      service: null,
      fetchable: false,
    })),
    itemsResolveRef: vi.fn(async () => ({ found: false as const })),
    itemsFetch: vi.fn(async () => ({ status: "rate_limited" as const })),
    ...over,
  };
}

interface Harness {
  run: () => Promise<void>;
  info: Array<{ msg: string; items: string[] }>;
  warn: string[];
  opened: string[];
  picks: Array<Array<{ label: string; kind?: number }>>;
  progress: string[];
  transport: unknown[];
  logWarn: string[];
}

function harness(opts: {
  client?: ReferenceClient | undefined;
  editor?: TextEditorLike | undefined;
  forge?: { service: string; host: string; repo: string } | undefined;
  infoClicks?: Array<string | undefined>;
  pick?: (items: ReadonlyArray<{ label: string }>) => { label: string } | undefined;
}): Harness & { forgeFor: ReturnType<typeof vi.fn> } {
  const h: Harness = {
    run: async () => undefined,
    info: [],
    warn: [],
    opened: [],
    picks: [],
    progress: [],
    transport: [],
    logWarn: [],
  };
  const clicks = [...(opts.infoClicks ?? [])];
  const forgeFor = vi.fn(async () => opts.forge);
  const deps: OpenReferenceDeps = {
    window: {
      showInformationMessage: async (msg: string, _o: unknown, ...items: string[]) => {
        h.info.push({ msg, items });
        return clicks.shift();
      },
      showWarningMessage: async (msg: string) => {
        h.warn.push(msg);
        return undefined;
      },
      showQuickPick: (async (items: readonly { label: string; kind?: number }[]) => {
        h.picks.push([...items]);
        return opts.pick?.(items);
      }) as OpenReferenceDeps["window"]["showQuickPick"],
      withProgress: (async (
        o: { title?: string },
        task: (p: unknown, t: unknown) => Promise<unknown>,
      ) => {
        h.progress.push(o.title ?? "");
        return task({ report: () => undefined }, {});
      }) as OpenReferenceDeps["window"]["withProgress"],
    },
    activeEditor: () => opts.editor,
    client: () => ("client" in opts ? opts.client : fakeClient()),
    forgeFor,
    openExternalUrl: async (url: string) => {
      h.opened.push(url);
    },
    noteTransportFailure: (e: unknown) => {
      h.transport.push(e);
    },
    log: {
      error: () => undefined,
      warn: (m: string) => {
        h.logWarn.push(m);
      },
      info: () => undefined,
      debug: () => undefined,
    },
  };
  h.run = createOpenReference(deps);
  return { ...h, forgeFor, run: h.run };
}

const URL_LINE = "// see https://github.com/o/r/pull/142 for context";
const urlEditor = (): TextEditorLike => editor({ line: URL_LINE, character: 12 });
const URL = "https://github.com/o/r/pull/142";

function foundUrl(url: string | null) {
  return async () => ({
    found: true as const,
    item: { id: "i1", service: "github", type: "pr", title: "Fix it", url, modified_at: 1 },
    matchKind: "exact" as const,
  });
}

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
