// Limits on single features: what they never send, name or reach.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { CALLS, listTsFiles, SRC } from "./helpers/source-scan.js";

// The Gateway's pre-mortem has a write-capable variant that this extension must
// never request; the word appears nowhere in src/, comments included.
describe("pre-mortem write path", () => {
  test("no file under src/ contains the write-variant parameter name", () => {
    const needle = ["re", "propose"].join("");
    const offenders = listTsFiles(SRC).filter((f) => readFileSync(f, "utf8").includes(needle));
    expect(offenders).toEqual([]);
  });
});

// The chip, Who Is On Call and the handoff read the local index and reach no
// model, so they sit outside the gate. Nothing under src/oncall/ may reach a
// gated call, directly or by importing the choke point.
describe("on call reaches no gated call", () => {
  const ONCALL = join(SRC, "oncall");

  test("no file under src/oncall/ imports the gate or makes a gated call", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(ONCALL)) {
      const text = readFileSync(file, "utf8");
      if (text.includes("egress/gated-client")) offenders.push(`${file}: imports the gate`);
      for (const call of CALLS) if (text.includes(call)) offenders.push(`${file}: ${call}`);
      if (/\.agents[A-Z]/.test(text)) offenders.push(`${file}: an agents* call`);
    }
    expect(offenders).toEqual([]);
  });

  test("the scan sees the on-call files", () => {
    expect(listTsFiles(ONCALL).length).toBeGreaterThan(0);
  });
});

// agents.negotiate takes a person; this extension is for the owner only.
describe("the contribution record is about you only", () => {
  test("no file under src/ containing agentsNegotiate contains personId", () => {
    const offenders = listTsFiles(SRC).filter((f) => {
      const text = readFileSync(f, "utf8");
      return text.includes("agentsNegotiate") && text.includes("personId");
    });
    expect(
      offenders,
      "owner ruling 2026-12-15: agents.negotiate is for you only; never send a person",
    ).toEqual([]);
  });

  test("the scan sees gated-client.ts", () => {
    const withNegotiate = listTsFiles(SRC).filter((f) =>
      readFileSync(f, "utf8").includes("agentsNegotiate"),
    );
    expect(
      withNegotiate.some((f) => f.replace(/\\/g, "/").endsWith("egress/gated-client.ts")),
    ).toBe(true);
  });
});

// Running a briefing composes a new one and may raise a desktop notification;
// the editor only reads stored runs. The method appears nowhere in src/.
describe("a briefing is never run", () => {
  // Needles built with join so this file does not trip other greps.
  const needles = [["briefing", "RunNow"].join(""), ["briefing", "runNow"].join(".")];

  test("no file under src/ names the run-now method", () => {
    const offenders: string[] = [];
    for (const file of listTsFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const n of needles) if (text.includes(n)) offenders.push(`${file}: ${n}`);
    }
    expect(offenders, "owner ruling 2026-12-15: running a briefing stays at the terminal").toEqual(
      [],
    );
  });

  test("the scan sees the files", () => {
    const all = listTsFiles(SRC).map((f) => f.replace(/\\/g, "/"));
    expect(all.some((f) => f.endsWith("src/briefing/client.ts"))).toBe(true);
    expect(all.length).toBeGreaterThan(100);
  });
});
