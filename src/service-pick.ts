import type { ServiceView } from "@nimbus-dev/client";
import type { CommandUi } from "./command-ui.js";
import { noCodicons, plainLine } from "./markdown-text.js";

// The "which service?" pick: the catalog's services, this repository's first,
// each once, then a row for typing a name the catalog does not hold. With no
// service to list the pick is skipped: a list whose only row is "Type a name…"
// invites typing the name into the filter, which hides that row.

const TYPE_A_NAME = "Type a name…";

export type CatalogServices =
  | { repo: readonly ServiceView[]; all: readonly ServiceView[] }
  | undefined;

export interface ServicePickOptions {
  placeHolder: string;
  /** The prompt of the typed-name box. */
  prompt: string;
  validate(name: string): string | undefined;
  /** How much of a catalog id a row shows. */
  maxLabel: number;
  /** Whether a catalog id may be listed at all; every id when absent. */
  listable?(id: string): boolean;
}

export async function pickServiceName(
  deps: Pick<CommandUi, "pick" | "input"> & { services(): Promise<CatalogServices> },
  options: ServicePickOptions,
): Promise<string | undefined> {
  const catalog = await deps.services();
  const seen = new Set<string>();
  const items: Array<{ label: string; service?: string; alwaysShow?: boolean }> = [];
  for (const s of [...(catalog?.repo ?? []), ...(catalog?.all ?? [])]) {
    if (seen.has(s.id) || options.listable?.(s.id) === false) continue;
    seen.add(s.id);
    items.push({ label: noCodicons(plainLine(s.id, options.maxLabel)), service: s.id });
  }
  if (items.length > 0) {
    // alwaysShow: a name typed into the filter must not hide the way to type one.
    items.push({ label: TYPE_A_NAME, alwaysShow: true });
    const picked = await deps.pick(items, { placeHolder: options.placeHolder });
    if (picked === undefined) return undefined;
    if (picked.service !== undefined) return picked.service;
  }
  const typed = await deps.input({
    prompt: options.prompt,
    value: "",
    validateInput: options.validate,
  });
  return typed?.trim();
}

export type ServiceItem = { label: string; service?: string; description?: string };

/**
 * A pick row per listable service, this repository's marked and first, each
 * service once.
 */
export function repoServiceItems(
  catalog: CatalogServices,
  listable: (s: ServiceView) => boolean,
): ServiceItem[] {
  const seen = new Set<string>();
  const items: ServiceItem[] = [];
  const add = (list: readonly ServiceView[], description: string | undefined): void => {
    for (const s of list) {
      if (seen.has(s.id) || !listable(s)) continue;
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
  return items;
}
