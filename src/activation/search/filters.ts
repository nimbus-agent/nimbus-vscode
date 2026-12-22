/**
 * The Filter button's facet pickers: service, type and modified window, each
 * written back into the query as a token. Search and the Index view both use them.
 */

import type { createConnectorOps } from "../../connectors/connector-client.js";
import { isUnconfigured } from "../../connectors/rows.js";
import { errMsg } from "../../logging.js";
import { withToken } from "../../search-query.js";

import type { Core } from "../core.js";

// The Filter button's Service… facet: how long to wait on the connector list,
// with no quick input on screen, before offering only the services seen.
const SERVICE_LIST_WAIT_MS = 3_000;

export function createSearchFilters(
  core: Core,
  connectorOps: ReturnType<typeof createConnectorOps>,
) {
  const { window, log } = core;

  // The Filter button's facet flow. It runs after the search picker has hidden
  // (VS Code shows one quick input at a time) and returns the query to re-open
  // with — the same text on Esc anywhere, since nothing was chosen.
  //
  const listConfiguredServices = async (logPrefix: string): Promise<string[]> => {
    // connectorListStatus returns every service the Gateway knows; only the
    // configured ones are worth offering.
    // Nothing is on screen while it loads, so the wait is capped: past
    // SERVICE_LIST_WAIT_MS the offer falls back to the services seen.
    let waited: ReturnType<typeof setTimeout> | undefined;
    try {
      const timedOut = Symbol("timed out");
      const listed = await Promise.race([
        connectorOps.list(),
        new Promise<typeof timedOut>((resolve) => {
          waited = setTimeout(() => resolve(timedOut), SERVICE_LIST_WAIT_MS);
        }),
      ]);
      if (listed === timedOut) {
        log.debug(
          `${logPrefix}: connectorListStatus took over ${SERVICE_LIST_WAIT_MS} ms; offering the seen services`,
        );
        return [];
      }
      return listed.filter((c) => !isUnconfigured(c)).map((c) => c.serviceId);
    } catch (e) {
      log.warn(`${logPrefix}: connectorListStatus failed: ${errMsg(e)}`);
      return [];
    } finally {
      if (waited !== undefined) clearTimeout(waited);
    }
  };

  type FilterChoice = { label: string; value: string | undefined };

  const chooseServiceFilter = async (
    value: string,
    seenServices: readonly string[],
    logPrefix: string,
    things: string,
  ): Promise<string> => {
    const configured = await listConfiguredServices(logPrefix);
    const services = [...new Set([...configured, ...seenServices])].sort((a, b) =>
      a.localeCompare(b),
    );
    const pick = await window.showQuickPick<FilterChoice>(
      [
        ...services.map((s) => ({ label: s, value: s })),
        { label: "Any service", value: undefined },
      ],
      { placeHolder: `Only ${things} from this service` },
    );
    return pick === undefined ? value : withToken(value, "service", pick.value);
  };

  const chooseTypeFilter = async (
    value: string,
    seenTypes: readonly string[],
    index: boolean,
    things: string,
  ): Promise<string> => {
    const pick = await window.showQuickPick<FilterChoice & { other?: true }>(
      [
        ...seenTypes.map((t) => ({ label: t, value: t })),
        { label: "Other…", value: undefined, other: true },
        { label: "Any type", value: undefined },
      ],
      { placeHolder: `Only ${things} of this type` },
    );
    if (pick === undefined) return value;
    if (pick.other !== true) return withToken(value, "type", pick.value);
    const typed = await window.showInputBox({
      prompt: index ? "Item type to filter the index by" : "Item type to search for",
      placeHolder: "e.g. pr, issue, file, email",
    });
    const t = typed?.trim() ?? "";
    return t === "" ? value : withToken(value, "type", t);
  };

  const chooseModifiedFilter = async (value: string, things: string): Promise<string> => {
    const pick = await window.showQuickPick<FilterChoice>(
      [
        { label: "Last 24 hours", value: "24h" },
        { label: "Last 7 days", value: "7d" },
        { label: "Last 30 days", value: "30d" },
        { label: "Any time", value: undefined },
      ],
      { placeHolder: `Only ${things} modified within` },
    );
    if (pick === undefined) return value;
    // withToken touches one key, so the window's other end goes separately.
    return withToken(withToken(value, "since", pick.value), "until", undefined);
  };

  // `noun` words the pickers for the surface asking: Search (the default) or
  // the Index view's Filter command. Only the wording differs.
  const chooseFilter = async (
    value: string,
    seen: { services: string[]; types: string[] },
    opts?: { noun?: "search" | "index" },
  ): Promise<string> => {
    const index = opts?.noun === "index";
    const logPrefix = index ? "index filter" : "search filter";
    const things = index ? "items" : "results";
    type Facet = { label: string; facet: "service" | "type" | "modified" | "clear" };
    const facet = await window.showQuickPick<Facet>(
      [
        { label: "Service…", facet: "service" },
        { label: "Type…", facet: "type" },
        { label: "Modified…", facet: "modified" },
        { label: "Clear filters", facet: "clear" },
      ],
      { placeHolder: index ? "Filter the index by…" : "Filter the search by…" },
    );
    if (facet === undefined) return value;
    switch (facet.facet) {
      case "clear":
        return withToken(
          withToken(
            withToken(withToken(value, "service", undefined), "type", undefined),
            "since",
            undefined,
          ),
          "until",
          undefined,
        );
      case "service":
        return await chooseServiceFilter(value, seen.services, logPrefix, things);
      case "type":
        return await chooseTypeFilter(value, seen.types, index, things);
      case "modified":
        return await chooseModifiedFilter(value, things);
    }
  };

  return chooseFilter;
}

export type ChooseFilter = ReturnType<typeof createSearchFilters>;
