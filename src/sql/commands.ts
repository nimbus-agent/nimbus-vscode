import { isJsonRpcError } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import { type IndexSqlClientLike, runIndexSql } from "./client.js";
import { flattenSql, wrapWithLimit } from "./query.js";
import { errorText, renderRows, sqlTitle } from "./render.js";

// Run SQL on the Local Index…: the user's own SELECT, capped, into a tab. In a
// trusted workspace an active `sql` editor runs as is (its selection first);
// in Restricted Mode the editor's text only pre-fills the input box, so a file
// a repository ships never runs without the user confirming it. Nothing from
// the SQL, the rows or an error's message is logged. No `vscode`.

export interface IndexSqlDeps extends CommandUi {
  client(): IndexSqlClientLike | undefined;
  latch: UnsupportedLatch;
  editorSql(): { languageId: string; selectionText: string; text: string } | undefined;
  isTrusted(): boolean;
}

const METHOD = "index.querySql";
const UNSUPPORTED = "This Gateway cannot run SQL on the index.";

function editorText(editor: { selectionText: string; text: string }): string {
  return editor.selectionText.trim() === "" ? editor.text : editor.selectionText;
}

export function createIndexSqlCommands(deps: IndexSqlDeps): { run(): Promise<void> } {
  let last = "";

  async function source(): Promise<string | undefined> {
    const editor = deps.editorSql();
    const fromEditor = editor?.languageId === "sql" ? editorText(editor) : undefined;
    if (fromEditor !== undefined && deps.isTrusted()) return fromEditor;
    return deps.input({
      prompt: "A SELECT to run on the local index (read-only, at most 500 rows shown)",
      // The input box is one line and drops line breaks, which would join a
      // `--` comment onto the next line; flatten keeps the meaning.
      value: flattenSql(fromEditor ?? last),
      validateInput: (s) => {
        const r = wrapWithLimit(s);
        return r.ok ? undefined : r.message;
      },
    });
  }

  return {
    async run(): Promise<void> {
      const origin = deps.client();
      if (origin === undefined) {
        void deps.info("Nimbus: not connected to the Gateway.");
        return;
      }
      const latched = deps.latch.get(METHOD);
      if (latched !== undefined) {
        void deps.warn(latched);
        return;
      }
      const sql = await source();
      if (sql === undefined) return;
      const wrapped = wrapWithLimit(sql);
      if (!wrapped.ok) {
        void deps.warn(wrapped.message);
        return;
      }
      last = sql;
      let rows: Record<string, unknown>[];
      try {
        rows = await deps.withProgress("Running SQL on the index…", () =>
          runIndexSql(origin, wrapped.sql),
        );
      } catch (e) {
        const code = isJsonRpcError(e) ? String(e.code) : "no code";
        deps.log.warn(`index SQL failed (${rpcErrorToken(e) ?? code})`);
        if (isMethodNotFound(e) && deps.client() === origin) {
          deps.latch.set(METHOD, UNSUPPORTED);
          void deps.warn(UNSUPPORTED);
          return;
        }
        void deps.error(errorText(e));
        return;
      }
      await deps.open(sqlTitle(sql), renderRows(sql, rows));
    },
  };
}
