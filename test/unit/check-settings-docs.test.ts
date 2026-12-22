import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const SCRIPT = resolve("scripts/check-settings-docs.mjs");
const BULLET = "- **Type:** boolean · **Default:** `true`";

let dir: string | undefined;

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

// The script reads package.json, README.md and docs/settings.md from the
// working directory, so a throwaway directory is a whole repository to it.
function check(settingsDoc: string): { status: number | null; output: string } {
  dir = mkdtempSync(join(tmpdir(), "settings-docs-"));
  mkdirSync(join(dir, "docs"));
  const properties = { "nimbus.one": {}, "nimbus.two": {} };
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ contributes: { configuration: { properties } } }),
  );
  writeFileSync(join(dir, "README.md"), "| `nimbus.one` | x |\n| `nimbus.two` | x |\n");
  writeFileSync(join(dir, "docs", "settings.md"), settingsDoc);
  const run = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

function doc(one: string, two: string, after = ""): string {
  return `# Settings\n\n### \`nimbus.one\`\n\n${one}\n\n### \`nimbus.two\`\n\n${two}\n${after}`;
}

describe("check-settings-docs", () => {
  test("passes when every section opens with its type and default", () => {
    expect(check(doc(`${BULLET}\n- Text.`, BULLET)).status).toBe(0);
  });

  test("accepts CRLF line endings", () => {
    expect(check(doc(BULLET, BULLET).replaceAll("\n", "\r\n")).status).toBe(0);
  });

  test("names only the section that gives its type in prose", () => {
    const { status, output } = check(doc("`boolean` (default `true`). Text.", BULLET));
    expect(status).toBe(1);
    expect(output).toContain("section for nimbus.one does not open with");
    expect(output).not.toContain("section for nimbus.two");
  });

  test("does not borrow the bullet of the section after it", () => {
    const { status, output } = check(doc("", BULLET));
    expect(status).toBe(1);
    expect(output).toContain("section for nimbus.one does not open with");
  });

  test("ends the last section at the next higher heading", () => {
    const { status, output } = check(doc(BULLET, "", `\n## Example\n\n${BULLET}\n`));
    expect(status).toBe(1);
    expect(output).toContain("section for nimbus.two does not open with");
  });

  test("fails a bullet with no default", () => {
    expect(check(doc("- **Type:** boolean", BULLET)).status).toBe(1);
  });

  test("reports a missing section once, as missing", () => {
    const { status, output } = check(`### \`nimbus.one\`\n\n${BULLET}\n`);
    expect(status).toBe(1);
    expect(output).toContain("docs/settings.md is missing a section for: nimbus.two");
    expect(output).not.toContain("does not open with");
  });
});
