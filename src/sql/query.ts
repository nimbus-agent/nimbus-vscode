// Pure: what the Raw SQL panel sends. One statement, starting SELECT or WITH,
// wrapped so at most ROW_LIMIT + 1 rows travel (the Gateway has no row cap).
// A tokenizer knows quotes, bracketed and backticked identifiers and both
// comment forms, so a `;` or `--` inside them is not mistaken for structure,
// and an unclosed one — which would swallow the wrapper's `) LIMIT` — is refused.

export const ROW_LIMIT = 500;
export const SQL_MAX = 20_000;

type Kind = "line-comment" | "block-comment" | "quoted" | "semicolon" | "space" | "word" | "other";
interface Token {
  kind: Kind;
  text: string;
  closed: boolean;
}

const CLOSERS: Readonly<Record<string, string>> = { "'": "'", '"': '"', "`": "`", "[": "]" };

/** The end of a quoted run starting at `i` (exclusive), and whether it closed. */
function quotedEnd(sql: string, i: number, closer: string): { end: number; closed: boolean } {
  let j = i + 1;
  for (;;) {
    const at = sql.indexOf(closer, j);
    if (at === -1) return { end: sql.length, closed: false };
    // '' "" `` escape themselves; ] does not.
    if (closer !== "]" && sql[at + 1] === closer) {
      j = at + 2;
      continue;
    }
    return { end: at + 1, closed: true };
  }
}

function commentToken(sql: string, i: number): Token | undefined {
  if (sql.startsWith("--", i)) {
    const nl = sql.indexOf("\n", i);
    const end = nl === -1 ? sql.length : nl;
    return { kind: "line-comment", text: sql.slice(i, end), closed: true };
  }
  if (sql.startsWith("/*", i)) {
    const at = sql.indexOf("*/", i + 2);
    const end = at === -1 ? sql.length : at + 2;
    return { kind: "block-comment", text: sql.slice(i, end), closed: at !== -1 };
  }
  return undefined;
}

function nextToken(sql: string, i: number): Token {
  const comment = commentToken(sql, i);
  if (comment !== undefined) return comment;
  const c = sql[i] ?? "";
  const closer = CLOSERS[c];
  if (closer !== undefined) {
    const { end, closed } = quotedEnd(sql, i, closer);
    return { kind: "quoted", text: sql.slice(i, end), closed };
  }
  if (c === ";") return { kind: "semicolon", text: c, closed: true };
  const space = /^\s+/.exec(sql.slice(i));
  if (space !== null) return { kind: "space", text: space[0], closed: true };
  const word = /^[A-Za-z_]\w*/.exec(sql.slice(i));
  if (word !== null) return { kind: "word", text: word[0], closed: true };
  return { kind: "other", text: c, closed: true };
}

function tokenize(sql: string): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < sql.length; ) {
    const t = nextToken(sql, i);
    out.push(t);
    i += t.text.length;
  }
  return out;
}

const isMeaningful = (t: Token): boolean =>
  t.kind !== "space" && t.kind !== "line-comment" && t.kind !== "block-comment";

type Wrapped = { ok: true; sql: string } | { ok: false; message: string };

function shapeProblem(tokens: readonly Token[]): string | undefined {
  if (tokens.some((t) => !t.closed)) {
    return "A comment, quote or bracket is not closed.";
  }
  const meaningful = tokens.filter(isMeaningful);
  const first = meaningful[0];
  if (first === undefined) return "There is no SQL to run, only comments or nothing.";
  const word = first.kind === "word" ? first.text.toUpperCase() : "";
  if (word !== "SELECT" && word !== "WITH") {
    return "Only a SELECT (or WITH … SELECT) statement can run on the index.";
  }
  const semi = meaningful.findIndex((t) => t.kind === "semicolon");
  if (semi !== -1 && semi !== meaningful.length - 1) {
    return "Run one statement at a time: the index runs one SELECT per query.";
  }
  return undefined;
}

export function wrapWithLimit(sql: string): Wrapped {
  if (sql.length > SQL_MAX)
    return { ok: false, message: "The SQL is longer than 20,000 characters." };
  const tokens = tokenize(sql);
  const problem = shapeProblem(tokens);
  if (problem !== undefined) return { ok: false, message: problem };
  const body = tokens
    .filter((t) => t.kind !== "semicolon")
    .map((t) => t.text)
    .join("")
    .trim();
  return { ok: true, sql: `SELECT * FROM (\n${body}\n) LIMIT ${ROW_LIMIT + 1}` };
}

/**
 * One line meaning the same, for an input box (which drops line breaks):
 * a `-- …` comment becomes `/* … *\/` and every run of whitespace outside
 * quotes one space. A line break inside a quoted string stays as it is.
 */
export function flattenSql(sql: string): string {
  return tokenize(sql)
    .map((t) => {
      if (t.kind === "space") return " ";
      if (t.kind === "line-comment")
        return `/* ${t.text.slice(2).trim().replaceAll("*/", "* /")} */`;
      if (t.kind === "block-comment") return t.text.replace(/\s+/g, " ");
      return t.text;
    })
    .join("")
    .trim();
}
