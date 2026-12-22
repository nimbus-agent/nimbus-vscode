import type { ServiceView } from "@nimbus-dev/client";
import type { CommandUi } from "./command-ui.js";
import { noCodicons, plainLine } from "./markdown-text.js";

// The "which service?" pick: the catalog's services, this repository's first,
// each once, then a row for typing a name the catalog does not hold.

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
  const items: Array<{ label: string; service?: string }> = [];
  for (const s of [...(catalog?.repo ?? []), ...(catalog?.all ?? [])]) {
    if (seen.has(s.id) || options.listable?.(s.id) === false) continue;
    seen.add(s.id);
    items.push({ label: noCodicons(plainLine(s.id, options.maxLabel)), service: s.id });
  }
  items.push({ label: TYPE_A_NAME });
  const picked = await deps.pick(items, { placeHolder: options.placeHolder });
  if (picked === undefined) return undefined;
  if (picked.service !== undefined) return picked.service;
  const typed = await deps.input({
    prompt: options.prompt,
    value: "",
    validateInput: options.validate,
  });
  return typed?.trim();
}
