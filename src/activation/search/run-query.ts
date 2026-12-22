/**
 * One picker's query: the text becomes the Gateway's parameters, and the rows
 * that come back become picks. The latest keystroke wins.
 */
import type { NimbusClient } from "@nimbus-dev/client";
import { errMsg, type Logger } from "../../logging.js";
import {
  buildPicks,
  type RankedResult,
  type ResultPick,
  type SearchPick,
  statusPick,
} from "../../search.js";
import { describeFilters, parseSearchQuery, toSearchParams } from "../../search-query.js";
import type { QuickPickLike, WindowApi } from "../../vscode-shim.js";

const SEARCH_EMPTY_HINT =
  'No results — "Nimbus: Troubleshoot Connection" shows the index\'s health.';

type RankedResults = Awaited<ReturnType<NimbusClient["searchRanked"]>>;

export interface QueryRunnerDeps {
  readonly qp: QuickPickLike<SearchPick>;
  readonly client: Pick<NimbusClient, "searchRanked">;
  readonly window: WindowApi;
  readonly log: Logger;
  readonly themeIcon: (id: string) => unknown;
  readonly limit: () => number;
  /** "search" reads filter tokens out of the box; "plain" sends it as words. */
  readonly mode: "search" | "plain";
  readonly emptyText: string | undefined;
  readonly exclude: ((r: RankedResult) => boolean) | undefined;
  readonly isDisposed: () => boolean;
  /** What the empty box of a search-mode picker lists. */
  readonly renderHistory: () => void;
  /** Where the services and types the results show are collected, for the Filter button. */
  readonly seenServices: Set<string>;
  readonly seenTypes: Set<string>;
}

export function createQueryRunner(deps: QueryRunnerDeps): (value: string) => Promise<void> {
  const { qp, client, window, log, themeIcon, mode, seenServices, seenTypes } = deps;
  let seq = 0;

  const prepareQuery = (value: string, q: string) => {
    if (mode !== "search") {
      return { params: { name: q }, filters: "", parsedCleanly: true, lead: [] as SearchPick[] };
    }
    const parsed = parseSearchQuery(value, Date.now());
    const params = toSearchParams(parsed);
    const filters = describeFilters(parsed);
    qp.title = filters === "" ? "Nimbus Search" : `Nimbus Search — ${filters}`;
    const parsedCleanly = parsed.errors.length === 0;
    const lead: SearchPick[] = parsedCleanly
      ? []
      : [statusPick(`$(warning) ${parsed.errors.join(" · ")}`)];
    return { params, filters, parsedCleanly, lead };
  };

  const decoratePicks = (picks: ResultPick[]): void => {
    for (const p of picks) {
      if (p.result.service !== "") seenServices.add(p.result.service);
      if (p.result.itemType !== undefined) seenTypes.add(p.result.itemType);
      if (p.canAttach === true) {
        p.buttons = [{ iconPath: themeIcon("add"), tooltip: "Attach to Ask" }];
      }
    }
  };

  const emptySearchLabel = (filters: string, plainEmpty: boolean): string => {
    if (filters !== "") return `No matching index records — filters: ${filters}`;
    if (plainEmpty) return SEARCH_EMPTY_HINT;
    return deps.emptyText ?? "No matching index records";
  };

  const showRows = (
    rows: RankedResults,
    filters: string,
    nothingCameBack: boolean,
    lead: SearchPick[],
  ): void => {
    const picks = buildPicks(rows, deps.exclude);
    decoratePicks(picks);
    const plainEmpty =
      nothingCameBack && mode === "search" && filters === "" && deps.emptyText === undefined;
    const empty = emptySearchLabel(filters, plainEmpty);
    qp.items = [...lead, ...(picks.length > 0 ? picks : [statusPick(empty)])];
  };

  /** False once the picker has closed or a newer keystroke has taken over. */
  const isCurrent = (mine: number): boolean => !deps.isDisposed() && mine === seq;

  const showFailure = (e: unknown): void => {
    log.error(`nimbus.search failed: ${errMsg(e)}`);
    qp.items = [];
    void window.showErrorMessage(`Nimbus search failed: ${errMsg(e)}`);
  };

  return async (value) => {
    const mine = ++seq;
    const q = value.trim();
    if (q.length === 0) {
      if (mode === "search") {
        qp.title = "Nimbus Search";
        deps.renderHistory();
      } else qp.items = [];
      qp.busy = false;
      return;
    }
    const { params, filters, parsedCleanly, lead } = prepareQuery(value, q);
    // Nothing left to search by (a lone malformed token): say why, run nothing.
    if (Object.keys(params).length === 0) {
      qp.items = lead;
      qp.busy = false;
      return;
    }
    qp.busy = true;
    try {
      const rows = await client.searchRanked({ ...params, limit: deps.limit() });
      if (!isCurrent(mine)) return; // pick closed, or a newer keystroke won
      // Nothing at all came back for a plain search (not rows a caller's
      // `exclude` removed): point at the troubleshooter's index health.
      showRows(rows, filters, parsedCleanly && rows.length === 0, lead);
    } catch (e) {
      if (isCurrent(mine)) showFailure(e);
    } finally {
      if (isCurrent(mine)) qp.busy = false;
    }
  };
}
