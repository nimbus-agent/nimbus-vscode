import { describe, expect, it } from "vitest";
import {
  ADVISORY_METHOD,
  ADVISORY_ROW,
  ADVISORY_TAB_LINE,
  readAdvisory,
} from "../../src/incidents/advisory.js";
import { remediationMarkdown } from "../../src/incidents/remediate.js";
import { createUnsupportedLatch } from "../../src/rpc-errors.js";

const ID = "inc_0123456789abcdef";
const logs: string[] = [];
const log = {
  error: (m: string) => logs.push(m),
  warn: (m: string) => logs.push(m),
  info: (m: string) => logs.push(m),
  debug: (m: string) => logs.push(m),
};
const client = (a: () => Promise<{ advisory: boolean }>) => {
  let calls = 0;
  return {
    c: {
      incidentAdvisory: () => {
        calls++;
        return a();
      },
    },
    calls: () => calls,
  };
};

describe("readAdvisory", () => {
  it("true only when the Gateway says so", async () => {
    const latch = createUnsupportedLatch();
    expect(await readAdvisory(client(async () => ({ advisory: true })).c, latch, log)).toBe(true);
    expect(await readAdvisory(client(async () => ({ advisory: false })).c, latch, log)).toBe(false);
  });

  it("a refusal or failure claims nothing, never rejects, never logs the message", async () => {
    const latch = createUnsupportedLatch();
    const unavailable = Object.assign(new Error("no remediation at C:/x"), {
      code: -32000,
      data: { code: "ERR_REMEDIATION_UNAVAILABLE" },
    });
    const f = client(async () => {
      throw unavailable;
    });
    expect(await readAdvisory(f.c, latch, log)).toBe(false);
    expect(latch.get(ADVISORY_METHOD)).toBeUndefined();
    expect(logs.join("\n")).not.toContain("C:/x");
  });

  it("-32601 latches: not asked again until reconnect", async () => {
    const latch = createUnsupportedLatch();
    const f = client(async () => {
      throw Object.assign(new Error("Method not found"), { code: -32601 });
    });
    expect(await readAdvisory(f.c, latch, log)).toBe(false);
    expect(await readAdvisory(f.c, latch, log)).toBe(false);
    expect(f.calls()).toBe(1);
  });
});

describe("the advisory sentence", () => {
  it("the tab keeps both commands and adds the sentence", () => {
    const md = remediationMarkdown(ID, true);
    expect(md).toContain(ADVISORY_TAB_LINE);
    expect(md).toContain(`nimbus incident remediate ${ID}\n`);
    expect(md).toContain(`--pick N --dry-run`);
    expect(remediationMarkdown(ID)).not.toContain(ADVISORY_TAB_LINE);
    expect(remediationMarkdown(ID, false)).not.toContain(ADVISORY_TAB_LINE);
    expect(ADVISORY_TAB_LINE).toContain("`nimbus incident advisory off`");
  });

  it("the view row names the off command in its tooltip", () => {
    expect(ADVISORY_ROW.label).toBe("Advisory mode is on: remediation is refused");
    expect(ADVISORY_ROW.tooltip).toContain("nimbus incident advisory off");
  });
});
