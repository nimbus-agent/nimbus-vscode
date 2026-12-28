// One currency of a cost report, with nothing in it until a test says otherwise.
import type { CostWhyCurrency } from "@nimbus-dev/client";

export const cur = (o: Partial<CostWhyCurrency>): CostWhyCurrency => ({
  current: 0,
  previous: 0,
  change: 0,
  changePct: null,
  spikeDay: null,
  movers: [],
  moversTruncated: 0,
  ...o,
});
