import { isJsonRpcError } from "@nimbus-dev/client";
import { redactAddresses } from "../email-shaped.js";
import {
  fenceFor,
  noCodicons,
  plainLine,
  proseLine,
  safeTitlePart,
  stripLineControls,
} from "../markdown-text.js";
import { trimEndWhile } from "../trim-chars.js";
import { ROW_LIMIT, SQL_MAX } from "./query.js";

// Pure: the Raw SQL panel's tab and its error sentences. Every cell and header
// has its addresses replaced before it is cut and escaped. No `vscode`.

const CELL_MAX = 200;
const COLUMN_MAX = 50;
const GATEWAY_TEXT_MAX = 300;

const NOTE =
  "*This reads the local database directly, so it shows what the typed views leave out (addresses aside, which are replaced): message bodies, people, pinned approval values. The tab is a local document.*";

export function cellText(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  if (typeof v === "string") return proseLine(redactAddresses(v), CELL_MAX);
  return "(blob)";
}

export function sqlTitle(sql: string): string {
  const firstLine = sql.split("\n").find((l) => l.trim() !== "") ?? "";
  const part = trimEndWhile(safeTitlePart(firstLine), /[;\s]/);
  return part === "" ? "Index SQL.md" : `Index SQL — ${part}.md`;
}

function rowCount(total: number, shown: number): string {
  if (total > ROW_LIMIT) {
    return `${ROW_LIMIT} of more than ${ROW_LIMIT} rows; add a LIMIT or a WHERE to see the rest.`;
  }
  return `${shown} ${shown === 1 ? "row" : "rows"}.`;
}

export function renderRows(sql: string, rows: readonly Record<string, unknown>[]): string {
  const echo = stripLineControls(sql.slice(0, SQL_MAX), SQL_MAX);
  const fence = fenceFor(echo);
  const out = ["# Index SQL", "", NOTE, "", `${fence}\n${echo}\n${fence}`, ""];
  const shown = rows.slice(0, ROW_LIMIT);
  if (shown.length === 0) {
    out.push("No rows.");
    return `${out.join("\n")}\n`;
  }
  out.push(rowCount(rows.length, shown.length), "");
  const columns: string[] = [];
  for (const row of shown)
    for (const k of Object.keys(row)) if (!columns.includes(k)) columns.push(k);
  const cols = columns.slice(0, COLUMN_MAX);
  if (columns.length > COLUMN_MAX)
    out.push(`${columns.length - COLUMN_MAX} more columns not shown.`, "");
  out.push(
    `| ${cols.map((c) => proseLine(redactAddresses(c), CELL_MAX) || " ").join(" | ")} |`,
    `| ${cols.map(() => "---").join(" | ")} |`,
  );
  for (const row of shown) out.push(`| ${cols.map((c) => cellText(row[c]) || " ").join(" | ")} |`);
  return `${out.join("\n")}\n`;
}

/** What the user is told when a query fails; never logged. */
export function errorText(e: unknown): string {
  if (isJsonRpcError(e)) {
    const text = noCodicons(plainLine(redactAddresses(e.message), GATEWAY_TEXT_MAX));
    if (e.code === -32602 && /forbidden keyword|disallowed pragma/i.test(e.message)) {
      return `The Gateway refused the SQL: ${text}. Its check matches that word anywhere, even inside a string or a comment.`;
    }
    return `The Gateway could not run the SQL: ${text}`;
  }
  return "Nimbus could not run the SQL.";
}
