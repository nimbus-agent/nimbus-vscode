/** One credential field to prompt for. `secret` fields use a masked input box. */
export type AuthField = {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
};

const PAT = (label: string): AuthField => ({
  name: "personalAccessToken",
  label,
  secret: true,
  required: true,
});

const ATLASSIAN_FIELDS: readonly AuthField[] = [
  { name: "atlassianEmail", label: "Atlassian account email", secret: false, required: true },
  {
    name: "apiBaseUrl",
    label: "Atlassian site URL",
    secret: false,
    required: true,
    placeholder: "https://your-team.atlassian.net",
  },
  { name: "token", label: "Atlassian API token", secret: true, required: true },
];

/**
 * A copy of what the Gateway's `connector.auth` accepts, service by service. The
 * Gateway owns the real list and can out-run this one; an unknown serviceId falls
 * back to GENERIC_FIELD rather than failing, and a rejected call reports the
 * Gateway's own message, which names the field it wanted. See docs/connectors.md.
 *
 * An empty array means "call with serviceId alone": the OAuth (PKCE) shape, where
 * the Gateway opens a browser, listens on a local port and ignores any token sent.
 */
const AUTH_CATALOG: Record<string, readonly AuthField[]> = {
  github: [PAT("GitHub personal access token")],
  gitlab: [PAT("GitLab personal access token")],
  bitbucket: [
    { name: "bitbucketUsername", label: "Atlassian account email", secret: false, required: true },
    { name: "token", label: "Atlassian API token", secret: true, required: true },
  ],
  jira: ATLASSIAN_FIELDS,
  confluence: ATLASSIAN_FIELDS,
  // AWS is deliberately absent: it takes a key pair with a region or profile, or a profile
  // alone, which a list of required fields cannot say. It uses the generic flow
  // (GENERIC_FIELD plus the "add another field" loop).
  azure: [
    { name: "azureTenantId", label: "Azure tenant id", secret: false, required: true },
    { name: "azureClientId", label: "Azure client id", secret: false, required: true },
    { name: "azureClientSecret", label: "Azure client secret", secret: true, required: true },
  ],
  gcp: [
    {
      name: "gcpCredentialsJsonPath",
      label: "Path to the GCP credentials JSON",
      secret: false,
      required: true,
    },
  ],
  // Signed in through the browser.
  google_drive: [],
  gmail: [],
  google_meet: [],
  google_calendar: [],
  onedrive: [],
  outlook: [],
  teams: [],
  slack: [],
  notion: [],
  mendeley: [],
  zoom: [],
  hubspot: [],
  miro: [],
  canva: [],
  figma: [],
  salesforce: [],
  workday: [],
};

/** What an unrecognised connector is asked for. Masked: assume it is a secret. */
export const GENERIC_FIELD: AuthField = {
  name: "token",
  label: "Credential",
  secret: true,
  required: true,
};

export function isKnownProvider(serviceId: string): boolean {
  return serviceId in AUTH_CATALOG;
}

export function authFieldsFor(serviceId: string): readonly AuthField[] {
  return AUTH_CATALOG[serviceId] ?? [GENERIC_FIELD];
}
