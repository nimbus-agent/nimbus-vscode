import type { CommandUi } from "../command-ui.js";
import { isMethodNotFound, rpcErrorToken, type UnsupportedLatch } from "../rpc-errors.js";
import {
  NO_SCHEDULES,
  renderSchedules,
  SCHEDULES_METHOD,
  SCHEDULES_TITLE,
  SCHEDULES_UNSUPPORTED,
  type SchedulesClientLike,
} from "./schedules.js";

// *Show Workflow Schedules*, over injected deps: one read, one tab. The
// Gateway's message is neither shown nor logged (it may carry a path); only
// its token. No `vscode`.

const NOT_CONNECTED = "Nimbus: not connected to the Gateway.";
const PROGRESS = "Reading the workflow schedules…";
const FAILED = "Nimbus could not read the workflow schedules.";
const RETRY = "Retry";

export interface ScheduleCommandDeps extends CommandUi {
  client(): SchedulesClientLike | undefined;
  latch: UnsupportedLatch;
}

export function createScheduleCommands(deps: ScheduleCommandDeps): { show(): Promise<void> } {
  async function show(): Promise<void> {
    for (;;) {
      const latched = deps.latch.get(SCHEDULES_METHOD);
      if (latched !== undefined) {
        void deps.warn(latched);
        return;
      }
      const c = deps.client();
      if (c === undefined) {
        void deps.info(NOT_CONNECTED);
        return;
      }
      try {
        const { schedules } = await deps.withProgress(PROGRESS, () => c.workflowScheduleList());
        if (schedules.length === 0) {
          void deps.info(NO_SCHEDULES);
          return;
        }
        await deps.open(SCHEDULES_TITLE, renderSchedules(schedules, deps.now()));
        return;
      } catch (e) {
        if (isMethodNotFound(e)) {
          deps.latch.set(SCHEDULES_METHOD, SCHEDULES_UNSUPPORTED);
          void deps.warn(SCHEDULES_UNSUPPORTED);
          return;
        }
        deps.log.warn(`schedules: the read failed (${rpcErrorToken(e) ?? "no token"})`);
        if ((await deps.error(FAILED, RETRY)) !== RETRY) return;
      }
    }
  }
  return { show };
}
