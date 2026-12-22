// How the incident commands report a refusal, an old Gateway or a lost connection.

import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import {
  createIncidentCommands,
  type IncidentCommandClient,
} from "../../src/incidents/commands.js";
import {
  INCIDENT_METHODS,
  INCIDENTS_FORBIDDEN,
  INCIDENTS_UNSUPPORTED,
} from "../../src/incidents/errors.js";
import { CONNECTION_CHANGED } from "../../src/incidents/incidents-view.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import {
  type Answer,
  DETAIL,
  NOT_CONNECTED,
  OPEN,
  ROWS,
  row,
  rpc,
  setup,
} from "./helpers/incidents-commands-harness.js";

describe("errors", () => {
  const each: Array<
    [string, keyof ReturnType<typeof createIncidentCommands>, string, (t: Answer[]) => object]
  > = [
    ["incident.get", "showRecord", "record", (q) => ({ gets: q })],
    ["incident.timeline", "showTimeline", "timeline", (q) => ({ timelines: q })],
    ["incident.findings", "showFindings", "findings", (q) => ({ findings: q })],
  ];

  for (const [method, name, , script] of each) {
    it(`${method}: a latched method is shown before any call`, async () => {
      const latch = createUnsupportedLatch();
      latch.set(method, INCIDENTS_UNSUPPORTED);
      const t = setup({ last: ROWS, latch });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.calls).toHaveLength(0);
      expect(t.pickCalls).toHaveLength(0);
      expect(t.messages).toEqual([["warn", INCIDENTS_UNSUPPORTED, []]]);
    });

    it(`${method}: -32601 shows the message and latches that method`, async () => {
      const latch = createUnsupportedLatch();
      const t = setup({ last: ROWS, latch, ...script([rpc(-32601, "Method not found")]) });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toEqual([["warn", INCIDENTS_UNSUPPORTED, []]]);
      expect(latch.get(method)).toBe(INCIDENTS_UNSUPPORTED);
      expect(t.opened).toHaveLength(0);
    });

    it(`${method}: forbidden shows its message and latches all four`, async () => {
      const latch = createUnsupportedLatch();
      const t = setup({
        last: ROWS,
        latch,
        ...script([rpc(-32000, "ERR_INCIDENT_FORBIDDEN_CLIENT: no")]),
      });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toEqual([["warn", INCIDENTS_FORBIDDEN, []]]);
      for (const m of INCIDENT_METHODS) expect(latch.get(m)).toBe(INCIDENTS_FORBIDDEN);
    });

    it(`${method}: invalid shows the message, no Retry`, async () => {
      const t = setup({ last: ROWS, ...script([rpc(-32602, "bad id")]) });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toEqual([["error", "bad id", []]]);
      expect(t.opened).toHaveLength(0);
    });

    it(`${method}: failed offers Retry, which repeats the call for the same record`, async () => {
      const t = setup({
        last: ROWS,
        buttons: ["Retry"],
        ...script([new Error("socket closed")]),
      });
      await (t.cmds[name] as (a?: unknown) => Promise<void>)(row(OPEN));
      expect(t.messages).toHaveLength(1);
      expect(t.messages[0]?.[0]).toBe("error");
      expect(t.messages[0]?.[1]).toContain("socket closed");
      expect(t.messages[0]?.[2]).toEqual(["Retry"]);
      expect(t.calls).toHaveLength(2);
      expect(t.calls[0]).toEqual(t.calls[1]);
      expect(t.opened).toHaveLength(1);
    });
  }

  it("a render failure is not reported as a Gateway failure with Retry", async () => {
    const t = setup({ last: ROWS, gets: [{ record: { ...DETAIL, versions: null } }] });
    await expect(t.cmds.showRecord(row(OPEN))).rejects.toThrow();
    expect(t.messages).toHaveLength(0);
    expect(t.calls).toHaveLength(1);
  });

  it("a Retry after the client was replaced stops with the connection-changed message", async () => {
    const t = setup({ last: ROWS, buttons: ["Retry"], gets: [new Error("socket closed")] });
    const other = { ...t.deps.client() } as IncidentCommandClient;
    let replaced = false;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : t.deps.client()),
      error: async (m: string, ...items: string[]) => {
        replaced = true;
        return t.deps.error(m, ...items);
      },
    });
    await cmds.showRecord(row(OPEN));
    expect(t.messages.at(-1)).toEqual(["warn", CONNECTION_CHANGED, []]);
    expect(t.calls).toHaveLength(1);
    expect(t.opened).toHaveLength(0);
  });

  it("a client replaced during the pick stops before sending the old load's id", async () => {
    const t = setup({ last: ROWS, picks: ["Payments down"] });
    const other = { ...t.deps.client() } as IncidentCommandClient;
    let replaced = false;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : t.deps.client()),
      pick: (async (items, opts) => {
        replaced = true;
        return t.deps.pick(items, opts);
      }) as CommandUi["pick"],
    });
    await cmds.showRecord();
    expect(t.calls).toHaveLength(0);
    expect(t.messages).toEqual([["warn", CONNECTION_CHANGED, []]]);
  });

  it("an error from a client replaced mid-call is not latched, and stops", async () => {
    const latch = createUnsupportedLatch();
    const t = setup({ last: ROWS, latch });
    const other = { ...t.deps.client() } as IncidentCommandClient;
    let replaced = false;
    const first = t.deps.client() as IncidentCommandClient;
    const cmds = createIncidentCommands({
      ...t.deps,
      client: () => (replaced ? other : first),
      withProgress: async () => {
        replaced = true;
        throw rpc(-32601, "Method not found");
      },
    });
    await cmds.showRecord(row(OPEN));
    expect(latch.get("incident.get")).toBeUndefined();
    expect(t.messages).toEqual([["warn", CONNECTION_CHANGED, []]]);
  });

  it("a Retry after the connection dropped says not connected", async () => {
    let connected = true;
    const t = setup({ last: ROWS, buttons: ["Retry"], gets: [new Error("socket closed")] });
    const deps = { ...t.deps, client: () => (connected ? t.deps.client() : undefined) };
    const cmds = createIncidentCommands({
      ...deps,
      error: async (m: string, ...items: string[]) => {
        connected = false;
        return t.deps.error(m, ...items);
      },
    });
    await cmds.showRecord(row(OPEN));
    expect(t.messages.at(-1)).toEqual(["info", NOT_CONNECTED, []]);
    expect(t.calls).toHaveLength(1);
  });
});
