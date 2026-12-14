import type { IacDriftFinding } from "@nimbus-dev/client";
import { describe, expect, it } from "vitest";
import { matchWorkdir, normalizeDir } from "../../src/iac/match.js";
import { isTerraformFile } from "../../src/iac/terraform.js";

const f = (workdir: string): IacDriftFinding => ({
  workdir,
  checkedAt: 0,
  startedBy: "schedule",
  status: "clean",
  driftCount: 0,
  plannedChanges: 0,
  lines: [],
});

describe("isTerraformFile", () => {
  it("matches language id and extensions, case-insensitively", () => {
    expect(isTerraformFile("x.txt", "terraform")).toBe(true);
    expect(isTerraformFile("C:\\a\\MAIN.TF", "plaintext")).toBe(true);
    expect(isTerraformFile("a/prod.tfvars", "plaintext")).toBe(true);
    expect(isTerraformFile("a/main.tf.bak", "plaintext")).toBe(false);
  });
});

describe("normalizeDir", () => {
  it("normalises slashes, trailing slash and win32 case", () => {
    expect(normalizeDir("C:\\Infra\\Prod\\", "win32")).toBe("c:/infra/prod");
    expect(normalizeDir("/Infra/", "linux")).toBe("/Infra");
  });
  it("rejects relative paths", () => {
    expect(normalizeDir("infra", "win32")).toBeUndefined();
  });
});

describe("matchWorkdir", () => {
  it("matches exactly and by ancestor on win32", () => {
    const fs = [f("C:\\Infra\\Prod")];
    expect(matchWorkdir("c:/infra/prod", fs, "win32")?.exact).toBe(true);
    const anc = matchWorkdir("c:\\infra\\prod\\modules\\net", fs, "win32");
    expect(anc?.exact).toBe(false);
    expect(anc?.finding.workdir).toBe("C:\\Infra\\Prod");
    expect(matchWorkdir("c:/infra/prod", [f("C:/Infra/Prod")], "win32")?.exact).toBe(true);
  });
  it("prefers the longest ancestor", () => {
    const fs = [f("/i"), f("/i/prod")];
    expect(matchWorkdir("/i/prod/x", fs, "linux")?.finding.workdir).toBe("/i/prod");
  });
  it("prefers exact over ancestor", () => {
    const fs = [f("/i"), f("/i/prod")];
    expect(matchWorkdir("/i", fs, "linux")?.exact).toBe(true);
  });
  it("does not match a sibling sharing a prefix", () => {
    expect(matchWorkdir("/infra/prod2", [f("/infra/prod")], "linux")).toBeUndefined();
  });
  it("ignores a relative workdir", () => {
    expect(matchWorkdir("infra", [f("infra")], "linux")).toBeUndefined();
  });
  it("is case-sensitive off Windows", () => {
    expect(matchWorkdir("/infra", [f("/Infra")], "linux")).toBeUndefined();
  });
});
