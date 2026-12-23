import type { PeopleGetResult, PeopleSearchParams, PersonView } from "@nimbus-dev/client";

/** The two `people.*` reads the editor makes; no model is reached. */
export interface PeopleClientLike {
  peopleGet(id: string): Promise<PeopleGetResult>;
  peopleSearch(params: PeopleSearchParams): Promise<PersonView[]>;
}
