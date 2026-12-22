import { describe, expect, test } from "vitest";

import { BRIEF_CATALOG, type BriefId, briefSpec, needsEditor } from "../../src/briefs/catalog.js";

describe("brief catalog", () => {
  test("carries all fourteen briefs", () => {
    expect(BRIEF_CATALOG.map((b) => b.id)).toEqual([
      "why",
      "ghost",
      "conflicts",
      "ownership",
      "decisions",
      "glossary",
      "changelog",
      "huddle",
      "janitor",
      "preflight",
      "oncall",
      "standup",
      "negotiate",
      "excellence",
    ]);
  });

  // whyPeek is deliberately absent from the catalog: it is a hover, not a row,
  // and an entry would put a dead row in the sidebar. Its gate exemption is
  // enforced by egress-choke-point.test.ts, which DISCOVERS call shapes rather
  // than trusting a hand-kept list.
  test("every entry is gated", () => {
    expect(BRIEF_CATALOG.filter((b) => !b.gated)).toEqual([]);
  });

  test("command ids are unique and namespaced", () => {
    const commands = BRIEF_CATALOG.map((b) => b.command);
    expect(new Set(commands).size).toBe(commands.length);
    for (const c of commands) expect(c.startsWith("nimbus.brief.")).toBe(true);
  });

  // briefs/commands.ts names a brief's command `nimbus.brief.<id>` in its log
  // lines, and activation/briefs.ts registers exactly those ids — so a row whose
  // command drifted from its id would log and register under different names.
  test("each command id is nimbus.brief.<its own id>", () => {
    for (const b of BRIEF_CATALOG) expect(b.command).toBe(`nimbus.brief.${b.id}`);
  });

  test("labels are human sentences, not agent names", () => {
    expect(briefSpec("why").label).toBe("Why is this here?");
    expect(briefSpec("ghost").label).toBe("Who knew this code?");
    expect(briefSpec("conflicts").label).toBe("Who else is touching this?");
    expect(briefSpec("decisions").label).toBe("Decisions here");
    expect(briefSpec("changelog").label).toBe("What changed lately?");
    expect(briefSpec("decisions").iconId).toBe("law");
    expect(briefSpec("changelog").iconId).toBe("history");
    expect(briefSpec("glossary").label).toBe("What does this mean?");
    expect(briefSpec("glossary").iconId).toBe("book");
    expect(briefSpec("glossary").context).toBe("term");
    expect(briefSpec("huddle").label).toBe("Team huddle");
    expect(briefSpec("janitor").label).toBe("Is this idle?");
    expect(briefSpec("preflight").label).toBe("Safe to deploy?");
  });

  test("context matches what each RPC actually requires", () => {
    expect(briefSpec("why").context).toBe("fileAndLine");
    expect(briefSpec("ghost").context).toBe("file");
    expect(briefSpec("conflicts").context).toBe("file");
    expect(briefSpec("ownership").context).toBe("repoFile");
    expect(briefSpec("ownership").label).toBe("Who owns this?");
    expect(briefSpec("decisions").context).toBe("service");
    expect(briefSpec("changelog").context).toBe("service");
    expect(briefSpec("huddle").context).toBe("none");
    expect(briefSpec("janitor").context).toBe("prompted");
    expect(briefSpec("preflight").context).toBe("prompted");
  });

  test("the on-call brief takes an incident, not an editor", () => {
    expect(briefSpec("oncall")).toEqual({
      id: "oncall",
      label: "On-call brief",
      iconId: "flame",
      command: "nimbus.brief.oncall",
      context: "incident",
      gated: true,
    });
    expect(needsEditor(briefSpec("oncall"))).toBe(false);
  });

  test("the team-day briefs ask for a window or a scope, never an editor", () => {
    expect(briefSpec("standup")).toEqual({
      id: "standup",
      label: "My standup",
      iconId: "calendar",
      command: "nimbus.brief.standup",
      context: "self",
      gated: true,
    });
    expect(briefSpec("negotiate")).toEqual({
      id: "negotiate",
      label: "My contribution record",
      iconId: "graph",
      command: "nimbus.brief.negotiate",
      context: "self",
      gated: true,
    });
    expect(briefSpec("excellence")).toEqual({
      id: "excellence",
      label: "How are our services doing?",
      iconId: "pulse",
      command: "nimbus.brief.excellence",
      context: "serviceScope",
      gated: true,
    });
    for (const id of ["standup", "negotiate", "excellence"] as const)
      expect(needsEditor(briefSpec(id))).toBe(false);
  });

  test("briefSpec throws on an unknown id rather than returning undefined", () => {
    expect(() => briefSpec("nope" as BriefId)).toThrow(/unknown brief/i);
  });

  test("only the editor-context briefs need an editor", () => {
    expect(BRIEF_CATALOG.filter(needsEditor).map((b) => b.id)).toEqual([
      "why",
      "ghost",
      "conflicts",
      "ownership",
    ]);
  });
});
