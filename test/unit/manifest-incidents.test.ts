import { describe, expect, test } from "vitest";

import {
  commands,
  contributes,
  itemContext,
  palette,
  views,
  viewTitle,
  welcome,
} from "./helpers/manifest.js";

const VIEW = "nimbus.incidentsView";
const ROW_WHEN = `view == ${VIEW} && viewItem =~ /^nimbus\\.incident/`;
const PAGERDUTY_WHEN = `view == ${VIEW} && viewItem =~ /^nimbus\\.incident\\.pagerduty/`;
const SERVICE_WHEN = `view == ${VIEW} && viewItem =~ /^nimbus\\.incident.*\\.service$/`;
const VALUES = [
  "nimbus.incident",
  "nimbus.incident.service",
  "nimbus.incident.pagerduty",
  "nimbus.incident.pagerduty.service",
];
/** The regex literal at the end of a `when` clause, as VS Code would read it. */
const whenRegex = (when: string): RegExp => {
  const m = /=~ \/(.*)\/$/.exec(when);
  if (m?.[1] === undefined) throw new Error(`no regex in ${when}`);
  return new RegExp(m[1]);
};

// id, title, icon (or none).
const COMMANDS: ReadonlyArray<readonly [string, string, string | undefined]> = [
  ["nimbus.showIncidentRecord", "Show Incident Record", undefined],
  ["nimbus.showIncidentTimeline", "Show Incident Timeline", undefined],
  ["nimbus.showIncidentFindings", "Show Incident Findings", "$(radio-tower)"],
  ["nimbus.showIncidentTimelineVersion", "Show an Earlier Timeline…", undefined],
  ["nimbus.showIncidentFindingsAll", "Show Incident Findings, Cleared Too", undefined],
  ["nimbus.showIncidentCascade", "Show Open Cascade", undefined],
  ["nimbus.goToDebtSymbol", "Go to Incident Debt Symbol…", undefined],
  ["nimbus.refreshIncidents", "Refresh Incidents", "$(refresh)"],
  ["nimbus.brief.oncall", "On-call brief", undefined],
];

describe("extension manifest: the Incidents view", () => {
  test("the view is named Incidents and sits directly after Your Branch", () => {
    const ids = views.map((v) => v.id);
    const at = ids.indexOf(VIEW);
    expect(at).toBeGreaterThan(0);
    expect(ids[at - 1]).toBe("nimbus.branchView");
    expect(views[at]?.name).toBe("Incidents");
  });

  test("its welcome shares the other tree views' three lines, then says what appears", () => {
    const entry = welcome.find((w) => w.view === VIEW);
    expect(entry?.when).toBe("!nimbus.connected");
    const lines = entry?.contents.split("\n") ?? [];
    const shared = welcome
      .find((w) => w.view === "nimbus.workflowsView")
      ?.contents.split("\n")
      .slice(0, 3);
    expect(shared).toEqual([
      "The Nimbus Gateway is not connected.",
      "[Start Gateway](command:nimbus.startGateway)",
      "[Troubleshoot](command:nimbus.troubleshootConnection)",
    ]);
    expect(lines.slice(0, 3)).toEqual(shared);
    expect(lines[3]).toBe(
      "Once connected, the incident records the Gateway has assembled appear here.",
    );
    expect(lines).toHaveLength(4);
  });

  test.each(COMMANDS)("%s is contributed as %s", (id, title, icon) => {
    const entry = commands.find((c) => c.command === id);
    expect(entry?.title).toBe(title);
    expect(entry?.category).toBe("Nimbus");
    expect(entry?.icon).toBe(icon);
  });

  // Each finds or prompts for its target, so each stays in the palette.
  test.each(COMMANDS.map(([id]) => id))("%s has no commandPalette entry", (id) => {
    expect(palette.find((e) => e.command === id)).toBeUndefined();
  });

  test.each(COMMANDS.map(([id]) => id))("%s carries no *Focus clause in any menu", (id) => {
    for (const [, entries] of Object.entries(contributes.menus ?? {})) {
      for (const e of entries ?? []) {
        if (e.command === id) expect(e.when ?? "").not.toMatch(/Focus/);
      }
    }
  });

  test("the title bar holds Refresh and Show Incident Findings as buttons, the rest in its overflow", () => {
    const entries = viewTitle.filter((e) => e.when === `view == ${VIEW}`);
    expect(entries).toEqual([
      { command: "nimbus.refreshIncidents", when: `view == ${VIEW}`, group: "navigation@1" },
      { command: "nimbus.showIncidentFindings", when: `view == ${VIEW}`, group: "navigation@2" },
      {
        command: "nimbus.showIncidentFindingsAll",
        when: `view == ${VIEW}`,
        group: "1_incidents@1",
      },
      { command: "nimbus.showIncidentCascade", when: `view == ${VIEW}`, group: "1_incidents@2" },
      { command: "nimbus.showIncidentDebt", when: `view == ${VIEW}`, group: "1_incidents@3" },
    ]);
    // Nothing else of this view's is in its title bar.
    expect(viewTitle.filter((e) => (e.when ?? "").includes(VIEW))).toHaveLength(5);
  });

  test("every incident row offers record, timelines and findings, in that order", () => {
    const onRows = itemContext.filter((e) => e.when === ROW_WHEN);
    expect(onRows.map((e) => [e.command, e.group])).toEqual([
      ["nimbus.showIncidentRecord", "1_incident@1"],
      ["nimbus.showIncidentTimeline", "1_incident@2"],
      ["nimbus.showIncidentTimelineVersion", "1_incident@3"],
      ["nimbus.showIncidentFindings", "1_incident@4"],
      ["nimbus.showIncidentFindingsAll", "1_incident@5"],
    ]);
  });

  test("the On-call brief is offered on PagerDuty rows only", () => {
    const brief = itemContext.filter((e) => e.command === "nimbus.brief.oncall");
    expect(brief.map((e) => e.when)).toEqual([PAGERDUTY_WHEN]);
  });

  test("who is on call is offered on rows with a service", () => {
    const entries = itemContext.filter((e) => e.command === "nimbus.showOncallNowFor");
    expect(entries.map((e) => e.when)).toEqual([SERVICE_WHEN]);
  });

  test("each row clause matches exactly the contextValues it should", () => {
    const matching = (when: string) => VALUES.filter((v) => whenRegex(when).test(v));
    expect(matching(ROW_WHEN)).toEqual(VALUES);
    expect(matching(PAGERDUTY_WHEN)).toEqual([
      "nimbus.incident.pagerduty",
      "nimbus.incident.pagerduty.service",
    ]);
    expect(matching(SERVICE_WHEN)).toEqual([
      "nimbus.incident.service",
      "nimbus.incident.pagerduty.service",
    ]);
  });

  test("nothing else of this view's is in its row context menu", () => {
    const all = itemContext.filter((e) => (e.when ?? "").includes(VIEW));
    expect(all).toHaveLength(7);
  });
});
