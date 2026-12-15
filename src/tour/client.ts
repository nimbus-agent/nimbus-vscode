import type { TourPlanParams, TourPlanResult } from "@nimbus-dev/client";

// The tour's one read, as a structural seam. It reads the local index and
// reaches no model, so it sits outside the gate. No `vscode`.
export interface TourClientLike {
  tourPlan(p?: TourPlanParams): Promise<TourPlanResult>;
}

export const TOUR_METHOD = "tour.plan";

export const TOUR_UNSUPPORTED =
  "This Gateway has no tour — update the Nimbus Gateway (7.31 or later), or it was started without a local index.";

export const TOUR_NO_INDEX =
  "This Gateway was started without a local index, so it has nothing to tour.";
