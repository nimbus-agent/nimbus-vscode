import type { PeopleGetResult } from "@nimbus-dev/client";

/** The one `people.*` read the editor makes; no model is reached. */
export interface PeopleClientLike {
  peopleGet(id: string): Promise<PeopleGetResult>;
}
