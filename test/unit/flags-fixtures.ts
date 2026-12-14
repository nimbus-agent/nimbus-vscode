import type { FlagView } from "@nimbus-dev/client";

export function flag(
  key: string,
  service = "launchdarkly",
  over: Partial<FlagView> = {},
): FlagView {
  return {
    id: `${service}:${key}`,
    service,
    key,
    title: key,
    url: null,
    environments: [],
    updatedAt: null,
    verdict: "fresh",
    rules: [],
    ...over,
  };
}
