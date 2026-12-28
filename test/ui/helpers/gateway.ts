import { VSBrowser } from "vscode-extension-tester";

import type { FakeGateway, RecordedRequest } from "../fake-gateway.js";

export function fake(): FakeGateway {
  const gw = (globalThis as { __nimbusFakeGateway?: FakeGateway }).__nimbusFakeGateway;
  if (gw === undefined) throw new Error("fake gateway not started by the runner");
  return gw;
}

// The calls that reach a model: what the pre-flight gate stands in front of.
// `agents.whyPeek` is the one `agents.*` read that does not (the blame hover).
function reachesAModel(method: string): boolean {
  return (
    (method.startsWith("agents.") && method !== "agents.whyPeek") || method.startsWith("engine.")
  );
}

/**
 * The model-bound methods the fake has recorded, in order. A connected
 * extension also polls in the background (connectors, approvals, on call, the
 * egress badge…), and any of those can land between two clicks; they are not
 * what a gate spec is asserting about, and the list of them grows with every
 * feature, so specs keep the model-bound calls rather than drop known pollers.
 */
export function modelBoundMethods(): string[] {
  return fake()
    .requests()
    .map((r) => r.method)
    .filter(reachesAModel);
}

/** Every method the fake has seen, for a failure message that says what happened. */
export function methodsSeen(): string {
  return JSON.stringify(
    fake()
      .requests()
      .map((r) => r.method),
  );
}

/**
 * Wait until the fake has recorded a call to `method`, and return the first.
 * A click resolves when it was dispatched; the request it causes still has to
 * leave the extension host and cross the socket, so an immediate read races it.
 */
export async function waitForRequest(method: string): Promise<RecordedRequest> {
  let found: RecordedRequest | undefined;
  try {
    await VSBrowser.instance.driver.wait(() => {
      found = fake()
        .requests()
        .find((r) => r.method === method);
      return found !== undefined;
    }, 10_000);
  } catch {
    // Timed out: the throw below says what did arrive.
  }
  if (found === undefined)
    throw new Error(`the fake never recorded ${method}; it saw ${methodsSeen()}`);
  return found;
}
