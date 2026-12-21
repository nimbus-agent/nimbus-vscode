import type {
  IncidentAdvisoryResult,
  IncidentFindingsParams,
  IncidentFindingsResult,
  IncidentGetResult,
  IncidentListParams,
  IncidentListResult,
  IncidentTimelineParams,
  IncidentTimelineResult,
} from "@nimbus-dev/client";

/**
 * The incident reads the editor uses, as a structural seam. All five read the
 * Gateway's local state and reach no model, so they sit outside the gate.
 * The proposals method is deliberately absent (owner ruling; see the spec): never expose it,
 * nor the advisory switch, which stays at the terminal.
 */
export interface IncidentsClientLike {
  incidentList(p?: IncidentListParams): Promise<IncidentListResult>;
  incidentGet(id: string): Promise<IncidentGetResult>;
  incidentTimeline(p: IncidentTimelineParams): Promise<IncidentTimelineResult>;
  incidentFindings(p?: IncidentFindingsParams): Promise<IncidentFindingsResult>;
  incidentAdvisory(): Promise<IncidentAdvisoryResult>;
}
