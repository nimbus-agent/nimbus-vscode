import type { ShareFile, ShareInboxRow, ShareRecord } from "@nimbus-dev/client";

export const NOW = Date.parse("2026-12-20T12:00:00Z");

export const BODY = {
  kind: "transcript",
  sessionId: "sess_1",
  createdAt: NOW - 3_600_000,
  expiresAt: null,
  redactionSet: ["token-abc"],
  origin: { label: "my-gateway", pubkey: "PUBKEY0123456789ABCDEFGH" },
  turns: [
    { role: "user", text: "how do I deploy?", timestamp: NOW - 3_600_000 },
    { role: "assistant", text: "run the pipeline", timestamp: NOW - 3_500_000 },
  ],
  toolCalls: [
    { toolId: "github.search", service: "github", params: { q: "deploy" }, status: "ok" },
  ],
};

export function record(over: Partial<ShareRecord> = {}): ShareRecord {
  return {
    id: 1,
    contentHash: "sha256:abc",
    kind: "transcript",
    sessionId: "sess_1",
    createdAt: NOW - 3_600_000,
    expiresAt: NOW + 7 * 86_400_000,
    redactionSet: ["token-abc"],
    provenance: null,
    bodyJson: JSON.stringify(BODY),
    sigJson: "{}",
    sink: "file",
    ...over,
  };
}

export function shareFile(over: Partial<ShareFile> = {}): ShareFile {
  return {
    format: "nimbus-share/v1",
    contentHash: "sha256:def",
    body: { ...BODY, origin: { label: "alice-gw", pubkey: "ALICEKEY0123456789XYZ" } },
    sig: { alg: "ed25519", pubkey: "ALICEKEY0123456789XYZ", signature: "s" },
    forwarding: { hops: 0, chain: [] },
    ...over,
  };
}

export function inboxRow(over: Partial<ShareInboxRow> = {}): ShareInboxRow {
  return {
    id: 7,
    recipientPubkey: "ME",
    contentHash: "sha256:def",
    direction: "received",
    share: shareFile(),
    originLabel: "alice-gw",
    hops: 1,
    receivedAt: NOW - 600_000,
    status: "unread",
    ...over,
  };
}
