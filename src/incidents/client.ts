import type {
  IncidentFindingsParams,
  IncidentFindingsResult,
  IncidentGetResult,
  IncidentListParams,
  IncidentListResult,
  IncidentTimelineParams,
  IncidentTimelineResult,
} from "@nimbus-dev/client";

/**
 * The incident reads the editor uses, as a structural seam. All four read the
 * Gateway's local records and reach no model, so they sit outside the gate.
 * `incidentProposals` is deliberately absent (owner ruling): never expose it.
 */
export interface IncidentsClientLike {
  incidentList(p?: IncidentListParams): Promise<IncidentListResult>;
  incidentGet(id: string): Promise<IncidentGetResult>;
  incidentTimeline(p: IncidentTimelineParams): Promise<IncidentTimelineResult>;
  incidentFindings(p?: IncidentFindingsParams): Promise<IncidentFindingsResult>;
}
