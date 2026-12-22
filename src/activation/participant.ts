/**
 * The `@nimbus` chat participant, the two language-model tools and the command the
 * HITL count opens.
 */

import { safeExternalUrl } from "../branch/safety.js";
import type {
  ParticipantClientLike,
  ParticipantDeps,
} from "../chat-participant/participant-types.js";
import { registerNimbusChatParticipant } from "../chat-participant/real-participant.js";
import type { createEgressGate } from "../egress/gate.js";
import {
  gateRawAgentInvoke,
  gateRawAskStream,
  gateRawParticipantBriefs,
} from "../egress/gated-client.js";
import type { createHitlRouter } from "../hitl/hitl-router.js";
import { registerNimbusLmTools } from "../lm-tools/real-lm-tools.js";
import type { createUnsupportedLatch } from "../rpc-errors.js";
import type { ChatSession } from "./chat-session.js";
import type { Core } from "./core.js";
import type { ActivateDeps } from "./deps.js";

export function registerParticipantAndTools(deps: {
  core: Core;
  session: ChatSession;
  egressRoots: () => readonly string[];
  egressGate: ReturnType<typeof createEgressGate>;
  latch: ReturnType<typeof createUnsupportedLatch>;
  hitlRouter: ReturnType<typeof createHitlRouter>;
  overrides: Pick<ActivateDeps, "registerChatParticipant" | "registerLmTools">;
}): void {
  const { core, session, egressRoots, egressGate, latch: unsupportedLatch } = deps;
  const { hitlRouter, overrides } = deps;
  const { ctx, settings, log, nimbus, register } = core;
  const chatPanelFactory = session.panels;

  const participantDeps: ParticipantDeps = {
    // Pass-through, like the Ask panel: the user typed the prompt (plus any
    // #file refs), so the gate records rather than prompts. searchRanked and
    // egressHead are forwarded untouched below; the ops RPCs are routed
    // through gateRawParticipantBriefs.
    //
    // NimbusClient is a class — every method lives on its prototype, not as an
    // own property — so `{ ...client }` copies none of them (only `ipc`
    // survives the spread). Each member ParticipantClientLike needs is named
    // and forwarded explicitly instead, with `this` preserved by wrapping in
    // an arrow rather than passing the method off `client` directly. That also
    // lets this object satisfy ParticipantClientLike for real, with no cast.
    client: () => {
      const client = nimbus();
      if (client === undefined) return undefined;
      const participantClient: ParticipantClientLike = {
        askStream: gateRawAskStream(client, egressGate, "participant", "@nimbus chat"),
        searchRanked: (params) => client.searchRanked(params),
        searchRankedWithRetrieval: (params) => client.searchRankedWithRetrieval(params),
        // Recorded, not prompted: a slash-command argument is text the user
        // just typed, and a modal must not interrupt a chat turn.
        briefs: gateRawParticipantBriefs(client, egressGate),
        metricsDora: (params) => client.metricsDora(params),
        egressHead: () => client.egressHead(),
      };
      return participantClient;
    },
    registerStreamWithHitl: session.streams.register,
    unregisterStreamWithHitl: session.streams.unregister,
    agent: () => settings.askAgent(),
    citationLimit: 5,
    reconnectCommand: "nimbus.troubleshootConnection",
    log,
    latch: unsupportedLatch,
    now: () => Date.now(),
    safeUrl: safeExternalUrl,
  };
  const registerParticipant = overrides.registerChatParticipant ?? registerNimbusChatParticipant;
  ctx.subscriptions.push(registerParticipant({ deps: participantDeps, log }));

  const registerLm = overrides.registerLmTools ?? registerNimbusLmTools;
  ctx.subscriptions.push(
    registerLm({
      deps: {
        // Another extension's agent drives this path, so it routes through the
        // seam like every other. The user-facing confirmation happens upstream
        // in prepareInvocation, which renders the same manifest.
        client: () => {
          const client = nimbus();
          return client === undefined
            ? undefined
            : {
                searchRanked: (p) => client.searchRanked(p),
                agentInvoke: gateRawAgentInvoke(client, egressGate, "lmTool"),
              };
        },
        askAgent: () => settings.askAgent(),
        roots: egressRoots,
        log,
      },
    }),
  );

  register("nimbus.showPendingHitl", () => {
    if (hitlRouter.snapshot().length === 0) return;
    chatPanelFactory.current()?.reveal();
  });
}
