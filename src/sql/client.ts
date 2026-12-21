// The one place in src/ that runs raw SQL on the index (Raw SQL panel). The
// user writes the SQL; no extension feature may build on the index's schema,
// which the Gateway may change at any release, so nothing else calls this or
// imports this file (test/unit/no-raw-sql-guard.test.ts).

export interface IndexSqlClientLike {
  querySql: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
}

export async function runIndexSql(
  client: IndexSqlClientLike,
  sql: string,
): Promise<Record<string, unknown>[]> {
  return (await client.querySql(sql)).rows;
}
