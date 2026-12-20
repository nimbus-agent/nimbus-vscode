import { JsonRpcError } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import type { CommandUi } from "../../src/command-ui.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";
import type { IndexSqlClientLike } from "../../src/sql/client.js";
import { createIndexSqlCommands } from "../../src/sql/commands.js";

const SECRET_SQL = "SELECT secret_column FROM t";

function setup(
  o: {
    editor?: { languageId: string; selectionText: string; text: string } | undefined;
    trusted?: boolean;
    typed?: string | undefined;
    rows?: Record<string, unknown>[] | Error;
    connected?: boolean;
  } = {},
) {
  const sent: string[] = [];
  const opened: Array<[string, string]> = [];
  const messages: Array<[string, string]> = [];
  const inputs: Array<{ value?: string; validateInput: (s: string) => string | undefined }> = [];
  const logs: string[] = [];
  const client: IndexSqlClientLike = {
    querySql: async (sql) => {
      sent.push(sql);
      if (o.rows instanceof Error) throw o.rows;
      return { rows: o.rows ?? [{ n: 1 }] };
    },
  };
  const msg = (kind: string) => async (m: string) => {
    messages.push([kind, m]);
    return undefined;
  };
  const ui: CommandUi = {
    pick: (async () => undefined) as CommandUi["pick"],
    input: async (opts) => {
      inputs.push(opts as (typeof inputs)[number]);
      return "typed" in o ? o.typed : "SELECT 2";
    },
    withProgress: async (_t, body) => body(),
    open: async (t, c) => {
      opened.push([t, c]);
    },
    info: msg("info"),
    warn: msg("warn"),
    error: msg("error"),
    now: () => 0,
    safeUrl: (u) => u,
    log: {
      error: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      info: (m: string) => logs.push(m),
      debug: (m: string) => logs.push(m),
    },
  };
  const latch = createUnsupportedLatch();
  const cmds = createIndexSqlCommands({
    ...ui,
    client: () => (o.connected === false ? undefined : client),
    latch,
    editorSql: () => o.editor,
    isTrusted: () => o.trusted ?? true,
  });
  return { cmds, sent, opened, messages, inputs, logs, latch };
}

const SQL_EDITOR = { languageId: "sql", selectionText: "", text: "SELECT 1;" };

describe("run SQL", () => {
  it("a trusted sql editor runs without asking; the selection wins", async () => {
    const t = setup({ editor: SQL_EDITOR });
    await t.cmds.run();
    expect(t.inputs).toEqual([]);
    expect(t.sent).toEqual(["SELECT * FROM (\nSELECT 1\n) LIMIT 501"]);
    expect(t.opened[0]?.[0]).toBe("Index SQL — SELECT 1.md");
    const s = setup({ editor: { ...SQL_EDITOR, selectionText: "SELECT 3" } });
    await s.cmds.run();
    expect(s.sent[0]).toContain("SELECT 3");
  });

  it("Restricted Mode pre-fills the input box instead of running the editor", async () => {
    const t = setup({ editor: SQL_EDITOR, trusted: false, typed: undefined });
    await t.cmds.run();
    expect(t.inputs[0]?.value).toBe("SELECT 1;");
    expect(t.sent).toEqual([]);
  });

  it("a multi-line editor query pre-fills as one line, since the input box drops line breaks", async () => {
    const t = setup({
      editor: { languageId: "sql", selectionText: "", text: "-- daily\nSELECT id\nFROM item" },
      trusted: false,
      typed: undefined,
    });
    await t.cmds.run();
    expect(t.inputs[0]?.value).toBe("/* daily */ SELECT id FROM item");
  });

  it("no sql editor: the input box, pre-filled with the last query", async () => {
    const t = setup({ typed: "SELECT 9" });
    await t.cmds.run();
    await t.cmds.run();
    expect(t.inputs[1]?.value).toBe("SELECT 9");
    expect(t.inputs[0]?.validateInput("DELETE FROM x")).toBeDefined();
    expect(t.inputs[0]?.validateInput("SELECT 1")).toBeUndefined();
  });

  it("a refused statement is said, nothing sent", async () => {
    const t = setup({ editor: { ...SQL_EDITOR, text: "SELECT 1; SELECT 2" } });
    await t.cmds.run();
    expect(t.sent).toEqual([]);
    expect(t.messages[0]?.[0]).toBe("warn");
  });

  it("not connected, then the latch after -32601", async () => {
    const off = setup({ connected: false });
    await off.cmds.run();
    expect(off.messages[0]?.[0]).toBe("info");
    const m = setup({ rows: new JsonRpcError("Method not found", -32601, undefined) });
    await m.cmds.run();
    expect(m.messages.at(-1)?.[0]).toBe("warn");
    await m.cmds.run();
    expect(m.sent).toHaveLength(1);
  });

  it("an error shows its sentence; the log never holds the SQL or a message", async () => {
    const t = setup({
      typed: SECRET_SQL,
      rows: new JsonRpcError("no such column: secret_column", -32603, undefined),
    });
    await t.cmds.run();
    expect(t.messages.at(-1)).toEqual([
      "error",
      "The Gateway could not run the SQL: no such column: secret_column",
    ]);
    expect(t.logs.join("\n")).not.toContain("secret_column");
  });
});
