import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

// Both stores are published from one job, so a re-run after one of them failed
// starts at the other again. Without `--skip-duplicate` it stops there.
const PUBLISH_WORKFLOW = join(__dirname, "..", "..", ".github", "workflows", "publish.yml");

describe("publish.yml", () => {
  const lines = readFileSync(PUBLISH_WORKFLOW, "utf8").split(/\r?\n/);

  test.each(["vsce publish", "ovsx publish"])("%s skips a version already published", (command) => {
    const runs = lines.filter((l) => /^\s*run:/.test(l) && l.includes(command));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toContain(" --skip-duplicate");
  });
});
