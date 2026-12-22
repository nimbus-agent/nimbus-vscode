import { describe, expect, it } from "vitest";

import { isRecordId, remediationMarkdown } from "../../src/incidents/remediate.js";

const ID = "inc_0123456789abcdef";

describe("remediationMarkdown", () => {
  it("shows both commands in their own sh fences", () => {
    const md = remediationMarkdown(ID);
    expect(md).toContain("## To act on it, at the terminal");
    expect(md).toContain(`\`\`\`sh\nnimbus incident remediate ${ID}\n\`\`\``);
    expect(md).toContain(`\`\`\`sh\nnimbus incident remediate ${ID} --pick N --dry-run\n\`\`\``);
    expect(md).toContain("replacing N with the proposal's number");
    expect(md).not.toContain("<n>");
    expect(md).toContain("you approve it at the terminal");
    expect(md).toContain("The editor cannot run either.");
  });
  it.each([
    "inc_XYZ",
    "inc_0123456789abcde f",
    "inc_0123456789abcdef;",
    "inc_0123456789abcde`",
    "inc_0123456789abcdef\n",
  ])("shows no command for %j", (id) => {
    const md = remediationMarkdown(id);
    expect(isRecordId(id)).toBe(false);
    expect(md).not.toContain("nimbus incident remediate");
    expect(md).toContain("This record's id is not in the expected form");
  });
});

describe("remediationMarkdown beside the proposals section", () => {
  it("points at the prp_ ids shown above instead of a number", () => {
    const md = remediationMarkdown(ID, false, true);
    expect(md).not.toContain("works them out");
    expect(md).not.toContain("replacing N");
    expect(md).toContain("--pick");
    expect(md).toContain("the proposal's prp_ id shown above");
    expect(md).toContain("stores them and lets you pick one when you run this");
    expect(md).toContain(`\`\`\`sh\nnimbus incident remediate ${ID}\n\`\`\``);
  });

  it("leaves today's text alone without proposals", () => {
    expect(remediationMarkdown(ID)).toBe(remediationMarkdown(ID, false, false));
    expect(remediationMarkdown(ID)).toContain("works them out");
  });
});
