/**
 * The client the Ask panel streams through: gated, and resolved on every call.
 */

import type { AskStreamHandle, AskStreamOptions } from "@nimbus-dev/client";
import type { ChatClientLike } from "../chat/chat-controller.js";
import type { createEgressGate } from "../egress/gate.js";
import { gateLazyAskStream } from "../egress/gated-client.js";
import type { Core } from "./core.js";

export function createGatedChatClient(
  nimbus: Core["nimbus"],
  egressGate: ReturnType<typeof createEgressGate>,
): ChatClientLike {
  // Pass-through: the user typed this, so the gate records rather than
  // prompts. Routing it anyway is what makes "no call site bypasses the
  // seam" true rather than aspirational.
  //
  // NimbusClient is a class — every method lives on its prototype, not as an
  // own property — so `{ ...full }` would copy none of them (only `ipc`
  // survives the spread). Each member ChatClientLike needs is named and
  // forwarded explicitly instead, with `this` preserved by wrapping in an
  // arrow rather than passing the method off `full` directly.
  // Resolve the client PER CALL rather than closing over the instance that is
  // live at creation time. `chatController` is cached for the life of the
  // panel and reset only by `panel.onDispose`, so a closed-over client
  // outlived every reconnect: `closeClient()` closes the old instance and
  // `tryConnect()` binds a NEW one, after which every call through the stale
  // handle throws "IPC client is not connected" — while the status bar reads
  // connected and the HITL subscription beside it HAS been re-bound.
  //
  // Rebuilding the controller on reconnect is the other candidate fix and is
  // the wrong one here: `ensureChatController` also registers
  // `panel.onMessage` and `panel.onDispose`, both of which append to listener
  // arrays on a panel that `createOrReveal` REUSES — so a rebuild would
  // double-handle every webview message. Lazy resolution matches what
  // `auditView`, `egressView`, `scm` and `briefCommands` already do
  // (`getClient: () => nimbus()`).
  const NOT_CONNECTED_MESSAGE =
    'Nimbus is not connected to the Gateway. Run "Nimbus: Reconnect to Gateway".';
  const requireLive = (): NonNullable<ReturnType<typeof nimbus>> => {
    const live = nimbus();
    if (live === undefined) throw new Error(NOT_CONNECTED_MESSAGE);
    return live;
  };
  const gatedChatClient: ChatClientLike = {
    // `gateLazyAskStream` rather than resolving the client and invoking the
    // raw stream method here: that call shape must stay inside the choke
    // point, which `egress-choke-point.test.ts` proves by scanning this file
    // for it. Doing the lazy hop inline is the obvious shortcut and the test
    // rejects it — including when it appears only inside a comment, as an
    // earlier draft of this one did.
    askStream: gateLazyAskStream<AskStreamHandle, AskStreamOptions>(
      () => nimbus(),
      egressGate,
      "ask",
      "Ask panel",
      NOT_CONNECTED_MESSAGE,
    ),
    cancelStream: async (streamId) => requireLive().cancelStream(streamId),
    getSessionTranscript: async (params) => requireLive().getSessionTranscript(params),
  };

  return gatedChatClient;
}
