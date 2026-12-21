import type { WorkflowScheduleEntry, WorkflowScheduleListResult } from "@nimbus-dev/client";
import { inlineCode, plainLine, proseLine } from "../markdown-text.js";
import { formatTabTime, formatWallTime } from "../sidebar/relative-time.js";

// Tree rows render no codicons, so the row text is plain, one line each.
// Pure: scheduled workflows, read-only — the Workflows view's rows and the
// `Workflow schedules.md` tab. `workflow.scheduleList` reads the Gateway's own
// database and reaches no model, so nothing here is gated. Resuming a run and
// clearing a schedule stay at the terminal. No `vscode`.

export interface SchedulesClientLike {
  workflowScheduleList(): Promise<WorkflowScheduleListResult>;
}

/** The latch key: a Gateway without the read is not asked again until reconnect. */
export const SCHEDULES_METHOD = "workflow.scheduleList";
export const SCHEDULES_UNSUPPORTED =
  "This Gateway does not list workflow schedules — update the Nimbus Gateway.";
export const NO_SCHEDULES = "No workflow runs on a schedule.";
export const SCHEDULES_TITLE = "Workflow schedules.md";

const TEXT_MAX = 200;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** A run id safe to put in a terminal line: no leading `-`, nothing a shell reads. */
export function isRunId(id: string): boolean {
  return RUN_ID.test(id);
}

/** A run status as words: `blocked_on_approval` reads *blocked on approval*. */
const words = (status: string): string => status.replaceAll("_", " ");

export function scheduleLabel(e: WorkflowScheduleEntry): string {
  return plainLine(e.name, TEXT_MAX);
}

function waiting(e: WorkflowScheduleEntry): string {
  return e.blockedStepLabel === null
    ? "waiting for you"
    : `waiting for you at ${plainLine(e.blockedStepLabel, TEXT_MAX)}`;
}

export function scheduleDescription(e: WorkflowScheduleEntry, now: number): string {
  if (e.blockedRunId !== null) return waiting(e);
  if (e.nextFireAt === null) return "not due";
  if (e.nextFireAt <= now) return "due now";
  return `next ${formatWallTime(now, e.nextFireAt)}`;
}

export function scheduleIcon(e: WorkflowScheduleEntry): string {
  return e.blockedRunId === null ? "calendar" : "warning";
}

export function scheduleTooltip(e: WorkflowScheduleEntry, now: number): string {
  const last =
    e.lastFireAt === null ? "never fired" : `last fired ${formatWallTime(now, e.lastFireAt)}`;
  const status =
    e.lastRunStatus === null ? "" : `, last run ${plainLine(words(e.lastRunStatus), 60)}`;
  return `${plainLine(e.schedule, TEXT_MAX)} (${plainLine(e.timezone, 80)}) · ${last}${status}`;
}

function section(e: WorkflowScheduleEntry, now: number): string[] {
  const out = [
    `## ${proseLine(e.name, TEXT_MAX)}`,
    "",
    `- **Schedule:** ${inlineCode(plainLine(e.schedule, TEXT_MAX))} in ${inlineCode(plainLine(e.timezone, 80))}`,
    `- **Next:** ${e.nextFireAt === null ? "not due" : formatTabTime(now, e.nextFireAt)}`,
    `- **Last fired:** ${e.lastFireAt === null ? "never" : formatTabTime(now, e.lastFireAt)}`,
    `- **Last run:** ${e.lastRunStatus === null ? "none yet" : proseLine(words(e.lastRunStatus), 60)}`,
  ];
  if (e.blockedRunId === null) return out;
  const step =
    e.blockedStepLabel === null ? "" : ` at step ${proseLine(e.blockedStepLabel, TEXT_MAX)}`;
  out.push("", `A scheduled run is waiting for your approval${step}; a scheduled run never asks.`);
  if (isRunId(e.blockedRunId)) {
    out.push(
      "To continue it, you approving at the terminal, copy this line and run it there:",
      "",
      "```",
      `nimbus workflow resume ${e.blockedRunId}`,
      "```",
    );
  } else {
    out.push("Its run id is not in the expected form; run `nimbus workflow list` to find it.");
  }
  return out;
}

export function renderSchedules(list: readonly WorkflowScheduleEntry[], now: number): string {
  const parts = [
    "Workflows that run on a schedule, read from the Gateway. Setting or clearing a schedule stays at the terminal (`nimbus workflow save … --schedule`, `nimbus workflow unschedule`).",
    ...list.map((e) => section(e, now).join("\n")),
  ];
  return `${parts.join("\n\n")}\n`;
}
