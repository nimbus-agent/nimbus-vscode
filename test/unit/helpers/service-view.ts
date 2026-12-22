// A service-catalog entry with nothing filled in beyond what a test gives it.
import type { ServiceView } from "@nimbus-dev/client";

export function serviceView(over: Partial<ServiceView> & { id: string }): ServiceView {
  return {
    declared: false,
    sources: [],
    repos: [],
    owners: [],
    system: null,
    lifecycle: null,
    catalogRef: null,
    codeowners: "none",
    notes: [],
    ...over,
  } as ServiceView;
}
