import type { FlagsListParams, FlagsListResult, ServiceView } from "@nimbus-dev/client";
import { errMsg } from "../logging.js";
import { isInvalidParams } from "../services/deploy-check.js";
import { renderFlagList } from "./render-list.js";

const LIMIT = 500;
const ALL_FLAGS = "All flags";

export interface ShowFlagsDeps {
  client(): { flagsList(p?: FlagsListParams): Promise<FlagsListResult> } | undefined;
  /** undefined when the catalog is empty or unreadable: the picker still offers All flags. */
  services(): Promise<{ repo: readonly ServiceView[]; all: readonly ServiceView[] } | undefined>;
  window: {
    showQuickPick<T extends { label: string }>(
      items: readonly T[],
      options?: { placeHolder?: string },
    ): PromiseLike<T | undefined>;
    showErrorMessage(message: string): unknown;
    showInformationMessage(message: string): unknown;
  };
  open(title: string, content: string): Promise<void>;
  safeUrl(u: string): string | undefined;
  now(): number;
}

type Item = { label: string; service?: string; description?: string };

/** `nimbus.showFlags`: local-index read, no model, so outside the egress gate. */
export async function showFlags(deps: ShowFlagsDeps): Promise<void> {
  if (deps.client() === undefined) {
    void deps.window.showErrorMessage("Nimbus: not connected to the Gateway.");
    return;
  }
  const catalog = await deps.services();
  const seen = new Set<string>();
  const items: Item[] = [];
  const add = (list: readonly ServiceView[], description: string | undefined): void => {
    for (const s of list) {
      if (!s.declared || seen.has(s.id)) continue;
      seen.add(s.id);
      items.push({
        label: s.id,
        service: s.id,
        ...(description === undefined ? {} : { description }),
      });
    }
  };
  add(catalog?.repo ?? [], "this repository");
  add(catalog?.all ?? [], undefined);
  items.push({ label: ALL_FLAGS });
  const picked = await deps.window.showQuickPick(items, { placeHolder: "Which service's flags?" });
  if (picked === undefined) return;
  const client = deps.client();
  if (client === undefined) {
    void deps.window.showErrorMessage("Nimbus: not connected to the Gateway.");
    return;
  }
  const service = picked.service;
  let result: FlagsListResult;
  try {
    result = await client.flagsList(
      service === undefined ? { limit: LIMIT } : { service, limit: LIMIT },
    );
  } catch (e) {
    void deps.window.showErrorMessage(
      isInvalidParams(e)
        ? `Nimbus: the Gateway has no feature flags for ${service ?? "that service"}.`
        : `Nimbus: couldn't list feature flags: ${errMsg(e)}`,
    );
    return;
  }
  await deps.open(
    service === undefined ? "Feature flags.md" : `Feature flags — ${service}.md`,
    renderFlagList(service, result, deps.now(), deps.safeUrl),
  );
}
