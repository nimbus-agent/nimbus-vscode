import type { TribalClusterStatus, TribalListResult } from "@nimbus-dev/client";
import { latchedReadFailed, NOT_CONNECTED, readWithRetry, readyClient } from "../command-read.js";
import type { CommandUi } from "../command-ui.js";
import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import { TRIBAL_METHOD, TRIBAL_OFF, type TribalClientLike } from "./client.js";
import { renderTribal, tribalTitle } from "./render.js";

// *Show Repeated Questions…*, over injected deps: a status pick, one read, a
// tab. `-32601` means tribal knowledge is off (or older than the Gateway), which
// changes only with a restart, so it is latched until reconnect. The log carries
// a code or token only. No `vscode`.

const PICK_PLACEHOLDER = "Which repeated questions?";
const PROGRESS = "Reading the repeated questions…";
const FAILED = "Nimbus could not read the repeated questions.";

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
  return {
    async show(): Promise<void> {
      if (readyClient(deps, TRIBAL_METHOD, TRIBAL_OFF) === undefined) return;
      const picked = await deps.pick(PICKS, { placeHolder: PICK_PLACEHOLDER });
      if (picked === undefined) return;
      // The pick was open for as long as the user liked: ask for the client again.
      const origin = deps.client();
      if (origin === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      const { status } = picked;
      const list: TribalListResult | undefined = await readWithRetry(
        deps,
        PROGRESS,
        () => origin.tribalList(status === undefined ? {} : { status }),
        (e) =>
          latchedReadFailed(deps, e, {
            method: "tribal.list",
            latchKey: TRIBAL_METHOD,
            origin,
            refusal: (err) => (isMethodNotFound(err) ? TRIBAL_OFF : undefined),
            quiet: TRIBAL_OFF,
            failed: FAILED,
          }),
      );
      if (list === undefined) return;
      await deps.open(
        tribalTitle(status),
        renderTribal(list, status !== undefined, deps.now(), deps.safeUrl),
      );
    },
  };
}
