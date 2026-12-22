// An activation whose chat stream stays open, so an approval request can be routed inline to the panel.
import { vi } from "vitest";
import { type Captured, makeFixture } from "./activation-fixture.js";
import { type ActivateDeps, type ClientLike, makeFakeClient } from "./fake-gateway-client.js";

// A fixture whose chat stream yields one "token" event (enough for the chat
// controller to register the stream for HITL) and then hangs forever — so a
// HITL request naming that streamId routes inline (chatPanelVisibleAndFocused
// + streamRegistered both true), and the request stays pending until the test
// resolves it (via a webview hitlResponse, or by disposing the panel).
export function makeInlineHitlFixture(streamId = "s-inline"): {
  f: Captured & { deps: ActivateDeps };
  askStream: ReturnType<typeof vi.fn>;
} {
  let sentFirst = false;
  const askStream = vi.fn(() => ({
    streamId,
    cancel: vi.fn(async () => undefined),
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        if (!sentFirst) {
          sentFirst = true;
          return { value: { type: "token", text: "…" }, done: false };
        }
        return await new Promise<never>(() => undefined); // hang after the first event
      },
    }),
  }));
  const f = makeFixture({
    inputBoxAnswers: ["hi"],
    panelVisible: true,
    panelActive: true,
    openClient: makeFakeClient({ askStream } as unknown as Partial<ClientLike>),
  });
  return { f, askStream };
}
