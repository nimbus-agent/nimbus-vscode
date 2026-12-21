import type { TribalClusterStatus, TribalListResult } from "@nimbus-dev/client";
import type { CommandUi } from "../command-ui.js";
import { isMethodNotFound, rpcDataToken, type UnsupportedLatch } from "../rpc-errors.js";
import { TRIBAL_METHOD, TRIBAL_OFF, type TribalClientLike } from "./client.js";
import { renderTribal, tribalTitle } from "./render.js";

// *Show Repeated Questions…*, over injected deps: a status pick, one read, a
// tab. `-32601` means tribal knowledge is off (or older than the Gateway), which
// changes only with a restart, so it is latched until reconnect. The log carries
// a code or token only. No `vscode`.

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const PICK_PLACEHOLDER = "Which repeated questions?";
const PROGRESS = "Reading the repeated questions…";
const FAILED = "Nimbus could not read the repeated questions.";
const RETRY = "Retry";

type StatusPick = { label: string; status?: TribalClusterStatus };

const PICKS: StatusPick[] = [
  { label: "All" },
  { label: "Pending", status: "pending" },
  { label: "Suggested", status: "suggested" },
  { label: "Captured", status: "captured" },
  { label: "Dismissed", status: "dismissed" },
];

export interface TribalCommandDeps extends CommandUi {
  client(): TribalClientLike | undefined;
  latch: UnsupportedLatch;
}

export function createTribalCommands(deps: TribalCommandDeps): { show(): Promise<void> } {
  async function read(
    origin: TribalClientLike,
    status: TribalClusterStatus | undefined,
  ): Promise<TribalListResult | undefined> {
    for (;;) {
      try {
        return await deps.withProgress(PROGRESS, () =>
          origin.tribalList(status === undefined ? {} : { status }),
        );
      } catch (e) {
        const replaced = deps.client() !== origin;
        deps.log.warn(
          `tribal.list failed (${rpcDataToken(e) ?? (isMethodNotFound(e) ? "-32601" : "no token")}${replaced ? ", connection replaced" : ""})`,
        );
        if (replaced) return undefined;
        if (isMethodNotFound(e)) {
          deps.latch.set(TRIBAL_METHOD, TRIBAL_OFF);
          void deps.info(TRIBAL_OFF);
          return undefined;
        }
        if ((await deps.error(FAILED, RETRY)) !== RETRY) return undefined;
        if (deps.client() !== origin) return undefined;
      }
    }
  }

  return {
    async show(): Promise<void> {
      const latched = deps.latch.get(TRIBAL_METHOD);
      if (latched !== undefined) {
        void deps.info(latched);
        return;
      }
      if (deps.client() === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      const picked = await deps.pick(PICKS, { placeHolder: PICK_PLACEHOLDER });
      if (picked === undefined) return;
      const origin = deps.client();
      if (origin === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      const list = await read(origin, picked.status);
      if (list === undefined) return;
      await deps.open(
        tribalTitle(picked.status),
        renderTribal(list, picked.status !== undefined, deps.now(), deps.safeUrl),
      );
    },
  };
}
