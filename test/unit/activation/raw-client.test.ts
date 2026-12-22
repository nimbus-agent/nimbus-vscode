import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// The activation modules are where the real client is held, so they are held to
// the composition root's rule: an agent-bound member is reached only through
// src/egress/gated-client.ts. Member ACCESS is checked, not just the call
// shape, so a bound method cannot be handed on either.

const ACTIVATION = join(__dirname, "..", "..", "..", "src", "activation");

const files = readdirSync(ACTIVATION, { recursive: true, encoding: "utf8" }).filter((f) =>
  f.endsWith(".ts"),
);

const RAW_AGENT_MEMBER =
  /\.(?:agentInvoke|askStream|workflowRunStream|agents(?:Why|Ghost|Ownership|Decisions|Glossary|Changelog|Conflicts|Huddle|Janitor|Preflight|Catchup|Expert|Impact|Premortem|Oncall|Standup|Negotiate|Excellence))(?![A-Za-z])/;

describe("activation never touches the raw client's agent methods", () => {
  test("the scan sees the activation modules", () => {
    expect(files.length).toBeGreaterThan(40);
  });

  test("the pattern catches a bound method and allows the one exemption", () => {
    expect(RAW_AGENT_MEMBER.test("client.askStream.bind(client)")).toBe(true);
    expect(RAW_AGENT_MEMBER.test("client.agentsWhy(p)")).toBe(true);
    expect(RAW_AGENT_MEMBER.test("client.agentsWhyPeek(p)")).toBe(false);
  });

  test("no activation module reaches one", () => {
    const offenders = files.filter((f) =>
      RAW_AGENT_MEMBER.test(readFileSync(join(ACTIVATION, f), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
