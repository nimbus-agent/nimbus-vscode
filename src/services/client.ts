import type {
  DeployPreflightParams,
  DeployPreflightResult,
  FlagsListParams,
  FlagsListResult,
  FlagsShowResult,
  ServicesListParams,
  ServicesListResult,
} from "@nimbus-dev/client";

/** The slice of the Gateway client the services and flags surfaces read. */
export interface ServicesClientLike {
  servicesList(p?: ServicesListParams): Promise<ServicesListResult>;
  deployPreflight(p: DeployPreflightParams): Promise<DeployPreflightResult>;
  flagsList(p?: FlagsListParams): Promise<FlagsListResult>;
  flagsShow(key: string): Promise<FlagsShowResult>;
}
