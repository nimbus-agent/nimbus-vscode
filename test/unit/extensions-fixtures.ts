import type { RegistryInfoFull, RegistryInfoVersion, RegistrySearchHit } from "@nimbus-dev/client";

export const NOW = Date.parse("2026-12-20T12:00:00Z");

export function hit(over: Partial<RegistrySearchHit> = {}): RegistrySearchHit {
  return {
    registry: "main",
    id: "com.example.notion",
    name: "Notion",
    publisherId: "example",
    latestStable: "1.2.0",
    latestBeta: null,
    blocked: false,
    verifiedPublisher: null,
    quality: { score: 0.87, cases: 15, passed: 13 },
    ...over,
  };
}

export function version(over: Partial<RegistryInfoVersion> = {}): RegistryInfoVersion {
  return {
    version: "1.2.0",
    channel: "stable",
    publishedAt: "2026-12-01T00:00:00Z",
    packageSizeBytes: 123_456,
    blocked: false,
    quality: { score: 0.87, cases: 15, passed: 13 },
    ...over,
  };
}

export function info(over: Partial<RegistryInfoFull> = {}): RegistryInfoFull {
  return {
    registry: "main",
    id: "com.example.notion",
    publisherId: "example",
    publisherFingerprint: "SHA256:abcdef",
    reportUrl: "https://example.com/report",
    provenance: { builder: "github-actions" },
    evidence: { tested: true },
    evidenceFor: { version: "1.2.0", channel: "stable" },
    verifiedPublisher: null,
    versions: [
      version({ permissions: { network: ["api.notion.com"] }, access: { reads: "pages" } }),
    ],
    ...over,
  };
}
