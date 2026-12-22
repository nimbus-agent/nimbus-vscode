import type {
  StandingRuleView,
  WorkflowListResult,
  WorkflowListRunsParams,
  WorkflowListRunsResult,
} from "@nimbus-dev/client";

import { isMethodNotFound, type UnsupportedLatch } from "../rpc-errors.js";
import {
  STANDING_METHOD,
  STANDING_UNSUPPORTED,
  type StandingClientLike,
} from "../standing/client.js";
import {
  orderRules,
  ruleDescription,
  ruleIcon,
  ruleLabel,
  ruleTooltip,
  suggestionDescription,
  suggestionLabel,
  suggestionTooltip,
} from "../standing/rows.js";
import {
  NO_SCHEDULES,
  SCHEDULES_METHOD,
  SCHEDULES_UNSUPPORTED,
  type SchedulesClientLike,
  scheduleDescription,
  scheduleIcon,
  scheduleLabel,
  scheduleTooltip,
} from "../workflows/schedules.js";
import { nodePayload } from "./parse-helpers.js";
import {
  createDataView,
  errorRow,
  NOT_CONNECTED_ROW,
  type SidebarConnection,
  type SidebarItem,
  type SidebarView,
} from "./tree-view.js";
import { runToItem, type WorkflowPayload, workflowToItem } from "./workflows.js";

// The Gateway client capability this view needs. Both calls are read-only and
// reach no model, so nothing here routes through the egress pre-flight gate —
// read-only Gateway data is not egress, and this view is not an exception to it.
export interface WorkflowsClientLike {
  workflowList(): Promise<WorkflowListResult>;
  workflowListRuns(params: WorkflowListRunsParams): Promise<WorkflowListRunsResult>;
}

/** The Gateway clamps to 1..500; this is what one screenful of history costs. */
const DEFAULT_RUN_LIMIT = 20;

function payloadOf(item: SidebarItem): WorkflowPayload | undefined {
  const name = (nodePayload(item) as { workflowName?: unknown } | undefined)?.workflowName;
  return typeof name === "string" ? { workflowName: name } : undefined;
}

export const STANDING_RULES_GROUP = "nimbus.standing.rules";
export const STANDING_SUGGESTIONS_GROUP = "nimbus.standing.suggestions";
export const STANDING_RULE_CONTEXT = "nimbus.standingRule";
export const SHOW_STANDING_APPROVAL = "nimbus.showStandingApproval";
const RULE_KEY_PREFIX = "standing:";
export const SCHEDULES_GROUP = "nimbus.workflow.schedules";
export const SHOW_WORKFLOW_SCHEDULES = "nimbus.showWorkflowSchedules";

const SCHEDULES_GROUP_ROW: SidebarItem = {
  id: SCHEDULES_GROUP,
  label: "Schedules",
  tooltip: "Workflows that run on a schedule, and any scheduled run waiting for you",
  iconId: "calendar",
  children: [],
  collapsible: true,
};

export interface WorkflowsView extends SidebarView {
  /** The rule a row's key names, from the last expand on this connection; never a payload. */
  resolveStandingRule(key: string): StandingRuleView | undefined;
}

// Both groups load on expand, so opening the view costs no standing read.
const STANDING_GROUPS: readonly SidebarItem[] = [
  {
    id: STANDING_RULES_GROUP,
    label: "Standing approvals",
    tooltip: "Workflow write steps the owner approved to run without a prompt",
    iconId: "shield",
    children: [],
    collapsible: true,
  },
  {
    id: STANDING_SUGGESTIONS_GROUP,
    label: "Suggestions",
    tooltip: "Steps you keep approving; a standing approval for one is created at the terminal",
    iconId: "lightbulb",
    children: [],
    collapsible: true,
  },
];

export interface WorkflowsViewDeps {
  connection: SidebarConnection;
  getClient: () => WorkflowsClientLike | undefined;
  /** Supplied, the view adds the standing-approval groups. */
  standing?: () => StandingClientLike | undefined;
  /** Supplied, the view adds the Schedules group. */
  schedules?: () => SchedulesClientLike | undefined;
  latch?: UnsupportedLatch;
  runLimit?: number;
  now?: () => number;
}

/** What the rows read through: the view's dependencies, its connection count and its clock. */
interface ViewReads {
  deps: WorkflowsViewDeps;
  connection(): number;
  now(): number;
}

/** The schedules, read on expand; fenced like the standing reads. Each row opens the one tab. */
async function scheduleRows(view: ViewReads): Promise<SidebarItem[]> {
  const { deps } = view;
  const latched = deps.latch?.get(SCHEDULES_METHOD);
  if (latched !== undefined) return [{ label: latched, iconId: "info" }];
  const client = deps.schedules?.();
  if (client === undefined) return [NOT_CONNECTED_ROW];
  const mine = view.connection();
  try {
    const { schedules } = await client.workflowScheduleList();
    if (mine !== view.connection()) return [];
    if (schedules.length === 0) return [{ label: NO_SCHEDULES.replace(/\.$/, ""), iconId: "info" }];
    const at = view.now();
    return schedules.map((e) => ({
      label: scheduleLabel(e),
      description: scheduleDescription(e, at),
      tooltip: scheduleTooltip(e, at),
      iconId: scheduleIcon(e),
      command: {
        command: SHOW_WORKFLOW_SCHEDULES,
        title: "Show Workflow Schedules",
        arguments: [],
      },
    }));
  } catch (err) {
    if (mine !== view.connection()) return [];
    if (isMethodNotFound(err)) {
      deps.latch?.set(SCHEDULES_METHOD, SCHEDULES_UNSUPPORTED);
      return [{ label: SCHEDULES_UNSUPPORTED, iconId: "info" }];
    }
    return [errorRow("Failed to load schedules", err)];
  }
}

/** One standing read, fenced: a stale answer fills nothing and latches nothing. */
async function standingRead<T>(
  view: ViewReads,
  read: (c: StandingClientLike) => Promise<T>,
  show: (v: T) => SidebarItem[],
  failure: string,
  onFresh?: (v: T) => void,
): Promise<SidebarItem[]> {
  const { deps } = view;
  const latched = deps.latch?.get(STANDING_METHOD);
  if (latched !== undefined) return [{ label: latched, iconId: "info" }];
  const client = deps.standing?.();
  if (client === undefined) return [NOT_CONNECTED_ROW];
  const mine = view.connection();
  try {
    const v = await read(client);
    if (mine !== view.connection()) return [];
    onFresh?.(v);
    return show(v);
  } catch (err) {
    if (mine !== view.connection()) return [];
    if (isMethodNotFound(err)) {
      deps.latch?.set(STANDING_METHOD, STANDING_UNSUPPORTED);
      return [{ label: STANDING_UNSUPPORTED, iconId: "info" }];
    }
    return [errorRow(failure, err)];
  }
}

function ruleItems(list: readonly StandingRuleView[], clock: () => number): SidebarItem[] {
  if (list.length === 0) return [{ label: "No standing approvals", iconId: "info" }];
  const now = clock();
  return orderRules(list).map((r) => {
    const key = `${RULE_KEY_PREFIX}${r.id}`;
    return {
      id: key,
      label: ruleLabel(r),
      description: ruleDescription(r, now),
      tooltip: ruleTooltip(r, now),
      iconId: ruleIcon(String(r.state)),
      contextValue: STANDING_RULE_CONTEXT,
      command: {
        command: SHOW_STANDING_APPROVAL,
        title: "Show Standing Approval",
        arguments: [key],
      },
    };
  });
}

function suggestionRows(view: ViewReads): Promise<SidebarItem[]> {
  return standingRead(
    view,
    (c) => c.standingSuggestions(),
    ({ suggestions }) =>
      suggestions.length === 0
        ? [{ label: "No suggestions", iconId: "info" }]
        : suggestions.map((s) => ({
            label: suggestionLabel(s),
            description: suggestionDescription(s),
            tooltip: suggestionTooltip(s),
            iconId: "lightbulb",
          })),
    "Failed to load suggestions",
  );
}

/** A saved workflow's recent runs; a row this view did not build keeps its own children. */
async function runRows(view: ViewReads, item: SidebarItem): Promise<SidebarItem[]> {
  const { deps } = view;
  const payload = payloadOf(item);
  // A row we did not build (or a run row) has no name to fetch against.
  if (payload === undefined) return item.children ?? [];
  const client = deps.getClient();
  if (client === undefined) return [NOT_CONNECTED_ROW];
  try {
    const { runs } = await client.workflowListRuns({
      workflowName: payload.workflowName,
      limit: deps.runLimit ?? DEFAULT_RUN_LIMIT,
    });
    if (runs.length === 0) return [{ label: "Never run", iconId: "info" }];
    const at = view.now();
    return runs.map((r) => runToItem(r, at));
  } catch (err) {
    // Scoped to this workflow's children: one workflow's unreadable history
    // must not blank the whole view.
    return [errorRow("Failed to load runs", err)];
  }
}

/** The top level: the saved workflows, then whichever groups the view was given. */
async function topRows(view: ViewReads): Promise<SidebarItem[]> {
  const { deps } = view;
  const withGroups = (rows: SidebarItem[]): SidebarItem[] => [
    ...rows,
    ...(deps.standing === undefined ? [] : STANDING_GROUPS),
    ...(deps.schedules === undefined ? [] : [SCHEDULES_GROUP_ROW]),
  ];
  const client = deps.getClient();
  if (client === undefined) return [NOT_CONNECTED_ROW];
  try {
    const { workflows } = await client.workflowList();
    if (workflows.length === 0) {
      return withGroups([{ label: "No saved workflows", iconId: "info" }]);
    }
    const at = view.now();
    return withGroups(workflows.map((w) => workflowToItem(w, at)));
  } catch (err) {
    return withGroups([errorRow("Failed to load workflows", err)]);
  }
}

/**
 * Read-only Workflows view: one row per saved workflow, its recent runs
 * underneath. Runs load on expand rather than up front — eager children would
 * cost one `workflow.listRuns` round trip per saved workflow every time the
 * view opens, for rows nobody looked at.
 */
export function createWorkflowsView(deps: WorkflowsViewDeps): WorkflowsView {
  // Declared before createDataView: the connection can report synchronously
  // on subscribe, which runs onConnectionChange during construction.
  let connectionSeq = 0;
  let rulesSeq = 0;
  let rules = new Map<string, StandingRuleView>();
  const reads: ViewReads = {
    deps,
    connection: () => connectionSeq,
    now: () => (deps.now ?? Date.now)(),
  };

  function ruleRows(): Promise<SidebarItem[]> {
    const seq = ++rulesSeq;
    return standingRead(
      reads,
      (c) => c.standingList(),
      ({ rules: list }) => ruleItems(list, reads.now),
      "Failed to load standing approvals",
      ({ rules: list }) => {
        // A newer expand on the same connection wins over an older one.
        if (seq !== rulesSeq) return;
        rules = new Map(list.map((r) => [`${RULE_KEY_PREFIX}${r.id}`, r]));
      },
    );
  }

  const view = createDataView({
    connection: deps.connection,
    onConnectionChange: () => {
      connectionSeq++;
      rules = new Map();
    },
    loadData: () => topRows(reads),
    loadChildren: async (item) => {
      if (deps.schedules !== undefined && item.id === SCHEDULES_GROUP) return scheduleRows(reads);
      if (deps.standing !== undefined && item.id === STANDING_RULES_GROUP) return ruleRows();
      if (deps.standing !== undefined && item.id === STANDING_SUGGESTIONS_GROUP) {
        return suggestionRows(reads);
      }
      return runRows(reads, item);
    },
  });
  return Object.assign(view, {
    resolveStandingRule: (key: string): StandingRuleView | undefined => rules.get(key),
  });
}
