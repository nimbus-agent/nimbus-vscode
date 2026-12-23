import type { PersonView } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import type { PeopleClientLike } from "../../src/people/client.js";
import {
  createPeopleCommands,
  NOBODY_MATCHES,
  PEOPLE_METHOD,
  PEOPLE_UNSUPPORTED,
  SEARCH_FAILED,
  SEARCH_ITEM,
} from "../../src/people/commands.js";
import type { KnownPerson } from "../../src/people/known-people.js";
import { PeopleNotConnected, type PersonRead } from "../../src/people/person-cache.js";
import { personTitle, renderPerson } from "../../src/people/render.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const SECRET = "SENTINEL_canon@example.com";
const rpc = (code: number, message: string): Error => Object.assign(new Error(message), { code });
const PERSON = {
  id: "p1",
  displayName: "Dana Lee",
  canonicalEmail: SECRET,
  githubLogin: "dana",
  itemCount: 3,
  linked: true,
} as unknown as PersonView;

type Step = PersonRead | Error;

function setup(
  o: {
    steps?: Step[];
    known?: KnownPerson[];
    resolve?: (a: unknown) => { personId: string; label: string } | undefined;
    connected?: boolean;
    openFails?: boolean;
    buttons?: string[];
    typed?: string;
    found?: (PersonView[] | Error)[];
    /** What the connection becomes as a search settles. */
    replaceOnSearch?: "client" | "none";
    dropWhileTyping?: boolean;
    picked?: (items: readonly { label: string }[]) => unknown;
    /** What the connection becomes when a read fails: a new client, or none. */
    replaceOnFailure?: "client" | "none";
  } = {},
) {
  const steps = [...(o.steps ?? [{ kind: "person", person: PERSON } as PersonRead])];
  const buttons = [...(o.buttons ?? [])];
  const gets: string[] = [];
  const found = [...(o.found ?? [])];
  const searches: unknown[] = [];
  const boxes: Parameters<CommandUi["input"]>[0][] = [];
  const msgs: { level: string; text: string; items: string[] }[] = [];
  const opened: { title: string; body: string }[] = [];
  const logs: string[] = [];
  const progress: string[] = [];
  const picks: { items: readonly { label: string; kind?: number; description?: string }[] }[] = [];
  const latch = createUnsupportedLatch();
  const newClient = (): PeopleClientLike => ({
    peopleGet: () => Promise.reject(new Error("the cache reads people")),
    peopleSearch: async (params) => {
      searches.push(params);
      const s = found.shift();
      if (o.replaceOnSearch === "client") identity = newClient();
      if (o.replaceOnSearch === "none") identity = undefined;
      if (s instanceof Error) throw s;
      return s ?? [];
    },
  });
  let identity: PeopleClientLike | undefined = newClient();
  const msg =
    (level: string) =>
    (text: string, ...items: string[]) => {
      msgs.push({ level, text, items });
      return Promise.resolve(items.length > 0 ? buttons.shift() : undefined);
    };
  const ui: CommandUi = {
    pick: ((items: readonly { label: string; kind?: number; description?: string }[]) => {
      picks.push({ items });
      return Promise.resolve(o.picked?.(items));
    }) as CommandUi["pick"],
    input: (opts) => {
      boxes.push(opts);
      if (o.dropWhileTyping) identity = undefined;
      return Promise.resolve(o.typed);
    },
    withProgress: (t, b) => {
      progress.push(t);
      return b();
    },
    open: async (title, body) => {
      if (o.openFails) throw new Error(`boom ${SECRET}`);
      opened.push({ title, body });
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => 0,
    safeUrl: () => undefined,
    log: {
      info: (s: string) => logs.push(s),
      error: (s: string) => logs.push(s),
      debug: (s: string) => logs.push(s),
      warn: (s: string) => logs.push(s),
    } as unknown as CommandUi["log"],
  };
  const cmds = createPeopleCommands({
    ...ui,
    cache: {
      get: async (id: string) => {
        gets.push(id);
        const s = steps.shift();
        if (s instanceof Error) {
          if (o.replaceOnFailure === "client") identity = newClient();
          if (o.replaceOnFailure === "none") identity = undefined;
          throw s;
        }
        if (s === undefined) throw new Error("no step");
        return s;
      },
      clear: () => undefined,
    },
    known: () => o.known ?? [],
    resolveReviewer: o.resolve ?? (() => undefined),
    connected: () => o.connected !== false,
    client: () => identity,
    latch,
  });
  return { cmds, gets, msgs, opened, logs, progress, picks, latch, searches, boxes };
}

const KNOWN: KnownPerson[] = [
  { personId: "r1", label: "$(x) Dana", from: "reviewer" },
  { personId: "o1", label: "Omar", from: "owner" },
  { personId: "y1", label: "you", from: "you" },
];

describe("people commands", () => {
  it("a resolved row reads that id with no pick and opens the card", async () => {
    const t = setup({ resolve: () => ({ personId: "p1", label: "Dana" }) });
    await t.cmds.showPerson({ any: "row" });
    expect(t.picks).toEqual([]);
    expect(t.gets).toEqual(["p1"]);
    expect(t.progress).toEqual(["Reading the person from the index…"]);
    expect(t.opened).toEqual([{ title: personTitle(PERSON, "Dana"), body: renderPerson(PERSON) }]);
    expect(PEOPLE_METHOD).toBe("people.get");
  });

  it("an unresolved argument falls back to the pick, with groups and no icons", async () => {
    const t = setup({
      known: KNOWN,
      picked: (items) => items.find((i) => i.label.includes("Omar")),
    });
    await t.cmds.showPerson({ nope: 1 });
    const labels = t.picks[0]?.items.map((i) => i.label);
    expect(labels).toEqual([
      SEARCH_ITEM,
      "Reviewers on this branch's pull request",
      "\\$(x) Dana",
      "Owners from your last Who owns this?",
      "Omar",
      "You",
      "you",
    ]);
    expect(t.picks[0]?.items.filter((i) => i.kind === -1)).toHaveLength(3);
    expect(t.picks[0]?.items[2]?.description).toBe("Reviewers on this branch's pull request");
    expect(t.gets).toEqual(["o1"]);
  });

  it("an empty registry goes straight to the search box", async () => {
    const t = setup();
    await t.cmds.showPerson();
    expect(t.boxes).toHaveLength(1);
    expect(t.picks).toEqual([]);
    expect(t.searches).toEqual([]);
    expect(t.msgs).toEqual([]);
  });

  it("Escape reads nothing", async () => {
    const t = setup({ known: KNOWN });
    await t.cmds.showPerson();
    expect(t.gets).toEqual([]);
    expect(t.msgs).toEqual([]);
  });

  it("none says there is no record, naming the label", async () => {
    const t = setup({
      steps: [{ kind: "none" }],
      resolve: () => ({ personId: "p1", label: "Dana" }),
    });
    await t.cmds.showPerson({});
    expect(t.opened).toEqual([]);
    expect(t.msgs).toEqual([
      { level: "info", text: "Nimbus has no person record for Dana any more.", items: [] },
    ]);
  });

  it("latched: says so before any pick", async () => {
    const t = setup({ known: KNOWN });
    t.latch.set(PEOPLE_METHOD, PEOPLE_UNSUPPORTED);
    await t.cmds.showPerson();
    expect(t.picks).toEqual([]);
    expect(t.msgs[0]).toEqual({ level: "warn", text: PEOPLE_UNSUPPORTED, items: [] });
    expect(PEOPLE_UNSUPPORTED).toBe(
      "This Gateway has no people index \u2014 it was started without a local index.",
    );
  });

  it("disconnected, or PeopleNotConnected, says not connected", async () => {
    const a = setup({ known: KNOWN, connected: false });
    await a.cmds.showPerson();
    expect(a.picks).toEqual([]);
    expect(a.msgs[0]?.text).toBe("Nimbus: not connected to the Gateway.");
    const b = setup({
      steps: [new PeopleNotConnected()],
      resolve: () => ({ personId: "p1", label: "Dana" }),
    });
    await b.cmds.showPerson({});
    expect(b.msgs[0]).toEqual({
      level: "info",
      text: "Nimbus: not connected to the Gateway.",
      items: [],
    });
  });

  it("-32601 latches and shows", async () => {
    const t = setup({
      steps: [rpc(-32601, "nope")],
      resolve: () => ({ personId: "p1", label: "Dana" }),
    });
    await t.cmds.showPerson({});
    expect(t.latch.get(PEOPLE_METHOD)).toBe(PEOPLE_UNSUPPORTED);
    expect(t.msgs).toEqual([{ level: "warn", text: PEOPLE_UNSUPPORTED, items: [] }]);
  });

  it("-32602 shows the clamped message with no Retry", async () => {
    const t = setup({
      steps: [rpc(-32602, `bad ${"x".repeat(200)}`)],
      resolve: () => ({ personId: "p1", label: "Dana" }),
    });
    await t.cmds.showPerson({});
    expect(t.msgs).toHaveLength(1);
    expect(t.msgs[0]?.items).toEqual([]);
    expect(t.msgs[0]?.text.length).toBeLessThanOrEqual(81);
  });

  it("-32602 with an empty message falls back to the could-not sentence", async () => {
    for (const message of ["", "  \u200B "]) {
      const t = setup({
        steps: [rpc(-32602, message)],
        resolve: () => ({ personId: "p1", label: "Dana" }),
      });
      await t.cmds.showPerson({});
      expect(t.msgs).toEqual([
        { level: "error", text: "Nimbus could not read that person.", items: [] },
      ]);
    }
  });

  it("clamps the Gateway's -32602 message in the log to one line of 500", async () => {
    const t = setup({
      steps: [rpc(-32602, `a\nb ${"x".repeat(700)}`)],
      resolve: () => ({ personId: "p1", label: "Dana" }),
    });
    await t.cmds.showPerson({});
    const line = t.logs.find((l) => l.startsWith("people: "));
    expect(line).toBeDefined();
    expect(line).not.toContain("\n");
    expect(line?.length).toBeLessThanOrEqual("people: ".length + 501);
  });

  it("other errors offer Retry, which asks again for the same id", async () => {
    const t = setup({
      steps: [rpc(-32000, "busy"), { kind: "person", person: PERSON }],
      resolve: () => ({ personId: "p1", label: "Dana" }),
      buttons: ["Retry"],
    });
    await t.cmds.showPerson({});
    expect(t.msgs[0]).toEqual({
      level: "error",
      text: "Nimbus could not read that person: busy",
      items: ["Retry"],
    });
    expect(t.gets).toEqual(["p1", "p1"]);
    expect(t.opened).toHaveLength(1);
  });

  it("a declined Retry stops", async () => {
    const t = setup({
      steps: [new Error("busy")],
      resolve: () => ({ personId: "p1", label: "Dana" }),
    });
    await t.cmds.showPerson({});
    expect(t.gets).toEqual(["p1"]);
    expect(t.opened).toEqual([]);
  });

  it.each([
    ["-32601", rpc(-32601, "nope from the old one")],
    ["-32000", rpc(-32000, "busy from the old one")],
    ["-32602", rpc(-32602, "bad from the old one")],
  ])("a %s from a replaced connection is neither latched nor retried", async (_c, err) => {
    const t = setup({
      steps: [err, { kind: "person", person: PERSON }],
      resolve: () => ({ personId: "p1", label: "Dana" }),
      buttons: ["Retry"],
      replaceOnFailure: "client",
    });
    await t.cmds.showPerson({});
    expect(t.latch.get(PEOPLE_METHOD)).toBeUndefined();
    expect(t.gets).toEqual(["p1"]);
    expect(t.msgs).toEqual([
      {
        level: "warn",
        text: "The Gateway connection changed; run the command again.",
        items: [],
      },
    ]);
    expect(JSON.stringify(t.logs)).not.toContain("the old one");
    expect(t.opened).toEqual([]);
  });

  it("a failure after the connection dropped says not connected", async () => {
    const t = setup({
      steps: [rpc(-32000, "busy")],
      resolve: () => ({ personId: "p1", label: "Dana" }),
      buttons: ["Retry"],
      replaceOnFailure: "none",
    });
    await t.cmds.showPerson({});
    expect(t.gets).toEqual(["p1"]);
    expect(t.msgs).toEqual([
      { level: "info", text: "Nimbus: not connected to the Gateway.", items: [] },
    ]);
  });

  it("a rejecting open gets no Retry and logs no exception text or e-mail", async () => {
    const t = setup({ openFails: true, resolve: () => ({ personId: "p1", label: "Dana" }) });
    await t.cmds.showPerson({});
    expect(t.gets).toEqual(["p1"]);
    const err = t.msgs.find((m) => m.level === "error");
    expect(err?.items).toEqual([]);
    expect(JSON.stringify([t.logs, t.msgs])).not.toContain(SECRET);
    expect(JSON.stringify([t.logs, t.msgs])).not.toContain("boom");
  });

  it("no log, message or title carries the e-mail", async () => {
    const t = setup({ resolve: () => ({ personId: "p1", label: "Dana" }) });
    await t.cmds.showPerson({});
    expect(JSON.stringify([t.logs, t.msgs, t.opened])).not.toContain(SECRET);
  });

  describe("an error message that would leak an id or address", () => {
    const FIXED = "Nimbus could not read that person.";
    const cases: Array<[string, string, number | undefined, string]> = [
      ["e-mail in -32602", "dana@corp.com", -32602, "unknown person dana@corp.com"],
      ["e-mail in generic", "dana@corp.com", undefined, "unknown person dana@corp.com"],
      ["id in -32602", "p_dana", -32602, "no such id p_dana here"],
      ["id in generic", "p_dana", undefined, "no such id p_dana here"],
    ];
    for (const [name, id, code, message] of cases) {
      it(name, async () => {
        const err = code === undefined ? new Error(message) : rpc(code, message);
        const t = setup({
          steps: [err, { kind: "person", person: PERSON }],
          resolve: () => ({ personId: id, label: "Dana" }),
          buttons: ["Retry"],
        });
        await t.cmds.showPerson({});
        expect(t.msgs[0]?.text).toBe(FIXED);
        expect(t.msgs[0]?.items).toEqual(code === undefined ? ["Retry"] : []);
        expect(t.gets).toEqual(code === undefined ? [id, id] : [id]);
        const all = JSON.stringify([t.logs, t.msgs]);
        expect(all).not.toContain(id);
        expect(all).not.toContain(SECRET);
        expect(t.logs.some((l) => l.includes(PEOPLE_METHOD))).toBe(true);
      });
    }

    it("a canonicalEmail sentinel in an RPC error message reaches neither log nor message", async () => {
      for (const code of [-32602, -32000]) {
        const t = setup({
          steps: [rpc(code, `failed for ${SECRET}`)],
          resolve: () => ({ personId: "p1", label: "Dana" }),
        });
        await t.cmds.showPerson({});
        expect(JSON.stringify([t.logs, t.msgs])).not.toContain(SECRET);
      }
    });
  });
});

describe("the people search", () => {
  const first = (items: readonly { label: string }[]): unknown => items[0];

  it("from the pick: sends the trimmed query, and the picked match opens with no second read", async () => {
    const t = setup({ known: KNOWN, picked: first, typed: "  dan ", found: [[PERSON]] });
    await t.cmds.showPerson();
    expect(t.searches).toEqual([{ query: "dan", limit: 25 }]);
    expect(t.gets).toEqual([]);
    expect(t.picks[1]?.items.map((i) => i.label)).toEqual(["Dana Lee"]);
    expect(t.opened).toEqual([{ title: personTitle(PERSON, ""), body: renderPerson(PERSON) }]);
    const shown = t.picks.flatMap((p) => p.items.map((i) => [i.label, i.description]));
    expect(JSON.stringify([shown, t.msgs, t.logs, t.opened])).not.toContain(SECRET);
  });

  it("the box refuses what the Gateway would misread, and it is checked again after", async () => {
    const t = setup({ typed: "   " });
    await t.cmds.showPerson();
    expect(t.searches).toEqual([]);
    const check = t.boxes[0]?.validateInput;
    expect(check?.("  ")).toBeDefined();
    expect(check?.("x".repeat(201))).toBeDefined();
    expect(check?.(` ${"x".repeat(200)} `)).toBeUndefined();
  });

  it("nobody matches: said without repeating the query", async () => {
    const t = setup({ typed: SECRET, found: [[]] });
    await t.cmds.showPerson();
    expect(t.msgs).toEqual([{ level: "info", text: NOBODY_MATCHES, items: [] }]);
    expect(t.picks).toEqual([]);
  });

  it("dismissing the matches opens nothing", async () => {
    const t = setup({ typed: "dan", found: [[PERSON]] });
    await t.cmds.showPerson();
    expect(t.picks).toHaveLength(1);
    expect(t.opened).toEqual([]);
  });

  it("a failure is a fixed sentence with Retry; only its code is logged", async () => {
    const t = setup({
      typed: SECRET,
      found: [rpc(-32000, `busy with ${SECRET}`), [PERSON]],
      buttons: ["Retry"],
      picked: first,
    });
    await t.cmds.showPerson();
    expect(t.msgs).toEqual([{ level: "error", text: SEARCH_FAILED, items: ["Retry"] }]);
    expect(t.logs).toEqual(["people.search failed (code -32000)"]);
    expect(t.searches).toHaveLength(2);
    expect(t.opened).toHaveLength(1);
  });

  it("a declined Retry and a -32602 stop", async () => {
    const a = setup({ typed: "dan", found: [new Error("busy")] });
    await a.cmds.showPerson();
    expect(a.searches).toHaveLength(1);
    expect(a.logs).toEqual(["people.search failed (code none)"]);
    const b = setup({ typed: "dan", found: [rpc(-32602, "bad")], buttons: ["Retry"] });
    await b.cmds.showPerson();
    expect(b.msgs).toEqual([{ level: "error", text: SEARCH_FAILED, items: [] }]);
  });

  it("-32601 latches the whole command", async () => {
    const t = setup({ typed: "dan", found: [rpc(-32601, "nope")] });
    await t.cmds.showPerson();
    expect(t.latch.get(PEOPLE_METHOD)).toBe(PEOPLE_UNSUPPORTED);
    expect(t.msgs).toEqual([{ level: "warn", text: PEOPLE_UNSUPPORTED, items: [] }]);
  });

  it("a connection lost while typing says so and sends nothing", async () => {
    const t = setup({ typed: "dan", dropWhileTyping: true });
    await t.cmds.showPerson();
    expect(t.searches).toEqual([]);
    expect(t.msgs[0]?.text).toBe("Nimbus: not connected to the Gateway.");
  });

  it.each([
    ["client", [PERSON], "The Gateway connection changed; run the command again."],
    ["client", rpc(-32601, "old"), "The Gateway connection changed; run the command again."],
    ["none", [PERSON], "Nimbus: not connected to the Gateway."],
  ] as const)(
    "a reply from a connection since replaced (%s) is dropped",
    async (to, reply, text) => {
      const t = setup({
        typed: "dan",
        found: [reply as PersonView[] | Error],
        replaceOnSearch: to,
        picked: first,
      });
      await t.cmds.showPerson();
      expect(t.msgs.map((m) => m.text)).toEqual([text]);
      expect(t.picks).toEqual([]);
      expect(t.latch.get(PEOPLE_METHOD)).toBeUndefined();
    },
  );
});
