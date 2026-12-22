// An index client that answers every item query with the same items, and records the queries.
import type { IndexedItem } from "@nimbus-dev/client";
import type { CiQueryLike } from "../../../src/branch/ci.js";

export function queryFake(items: IndexedItem[]): { client: CiQueryLike; calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    client: {
      queryItems: async (p) => {
        calls.push(p);
        return { items };
      },
    },
  };
}
