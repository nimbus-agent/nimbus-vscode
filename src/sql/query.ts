// Pure: what the Raw SQL panel sends. One statement, starting SELECT or WITH,
// wrapped so at most ROW_LIMIT + 1 rows travel (the Gateway has no row cap).
// The scan knows quotes, bracketed and backticked identifiers, and both
// comment forms, so a `;` or `--` inside them is not mistaken for structure.

export const ROW_LIMIT = 500;
export const SQL_MAX = 20_000;

type Scan = {
  firstWord: string | undefined;
  terminators: number[];
  meaningfulAfter: (i: number) => boolean;
};

function scan(sql: string): Scan {
  const terminators: number[] = [];
  const meaningful: number[] = [];
  let firstWord: string | undefined;
  let i = 0;
  const n = sql.length;
  const close: Record<string, string> = { "'": "'", '"': '"', "`": "`", "[": "]" };
  while (i < n) {
    const c = sql[i] ?? "";
    if (c === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? n : end + 1;
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    const closer = close[c];
    if (closer !== undefined) {
      meaningful.push(i);
      let j = i + 1;
      for (;;) {
        const end = sql.indexOf(closer, j);
        if (end === -1) {
          j = n;
          break;
        }
        // '' and "" escape themselves.
        if (closer !== "]" && sql[end + 1] === closer) {
          j = end + 2;
          continue;
        }
        j = end + 1;
        break;
      }
      i = j;
      continue;
    }
    if (c === ";") {
      terminators.push(i);
      i++;
      continue;
    }
    if (!/\s/.test(c)) {
      meaningful.push(i);
      if (firstWord === undefined) {
        const m = /^[A-Za-z_]+/.exec(sql.slice(i));
        firstWord = m?.[0] ?? c;
      }
    }
    i++;
  }
  return { firstWord, terminators, meaningfulAfter: (at) => meaningful.some((p) => p > at) };
}

export function wrapWithLimit(
  sql: string,
): { ok: true; sql: string } | { ok: false; message: string } {
  if (sql.length > SQL_MAX)
    return { ok: false, message: "The SQL is longer than 20,000 characters." };
  const s = scan(sql);
  if (s.firstWord === undefined)
    return { ok: false, message: "There is no SQL to run, only comments or nothing." };
  const word = s.firstWord.toUpperCase();
  if (word !== "SELECT" && word !== "WITH") {
    return {
      ok: false,
      message: "Only a SELECT (or WITH … SELECT) statement can run on the index.",
    };
  }
  const [first, ...rest] = s.terminators;
  if (first !== undefined && (rest.length > 0 || s.meaningfulAfter(first))) {
    return {
      ok: false,
      message: "Run one statement at a time: the index runs one SELECT per query.",
    };
  }
  const body = (first === undefined ? sql : sql.slice(0, first) + sql.slice(first + 1)).trim();
  return { ok: true, sql: `SELECT * FROM (\n${body}\n) LIMIT ${ROW_LIMIT + 1}` };
}
