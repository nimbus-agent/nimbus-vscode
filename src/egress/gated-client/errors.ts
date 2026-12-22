// Why a gated send did not happen: the preview was cancelled, or no client was left.

// Thrown instead of returned because the SCM helper already treats an
// `undefined` reply as "the agent returned no reply" — a cancelled send would
// otherwise show the wrong message. A distinguishable error keeps every call
// site's signature unchanged.
export class EgressCancelled extends Error {
  constructor() {
    super("Nimbus: send cancelled at the pre-flight preview.");
    this.name = "EgressCancelled";
  }
}

export function isEgressCancelled(e: unknown): boolean {
  return e instanceof EgressCancelled;
}

/** No client was left once the gate cleared: the Gateway went away during the preview. */
export class GatewayNotConnected extends Error {
  constructor() {
    super("not connected");
    this.name = "GatewayNotConnected";
  }
}
