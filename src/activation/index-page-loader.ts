/**
 * One page of the Index view, read through `queryItems`.
 */

import type { NimbusClient } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../logging.js";
import { parseIndexRow } from "../sidebar/index.js";
import type { IndexPage, IndexPageQuery } from "../sidebar/index-view.js";
import { parseAll } from "../sidebar/parse-helpers.js";

// The Index view's page loader. Throws without a client rather than returning
// an empty page, which the view would read as "nothing more to load". Page one
// carries no cursor key at all; a later page carries the previous nextCursor.
export function createIndexPageLoader(deps: {
  client: () => Pick<NimbusClient, "queryItems"> | undefined;
  limit: number;
  log: Pick<Logger, "warn">;
  noteTransportFailure: (e: unknown) => void;
}): (q: IndexPageQuery) => Promise<IndexPage> {
  return async (q) => {
    const client = deps.client();
    if (client === undefined) throw new Error("not connected");
    const { cursor, ...filter } = q;
    try {
      const res = await client.queryItems({
        ...filter,
        limit: deps.limit,
        ...(cursor !== undefined ? { cursor } : {}),
      });
      const seen = new Set<string>();
      const items = parseAll(res.items, parseIndexRow).filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
      return {
        items,
        rawCount: res.items.length,
        hasMore: res.hasMore,
        nextCursor: res.nextCursor ?? undefined,
      };
    } catch (e) {
      deps.log.warn(`Index queryItems failed: ${errMsg(e)}`);
      // A restarted Gateway leaves this client bound to a dead pipe; report it
      // so the connection manager reconnects (issue #82).
      deps.noteTransportFailure(e);
      throw e;
    }
  };
}
