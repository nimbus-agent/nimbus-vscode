import { describe, expect, test } from "vitest";

import { commands, configProperties, palette, scmTitle, viewTitle } from "./helpers/manifest.js";

const ID = "nimbus.draftPrDescription";

describe("Draft Pull Request Description in the manifest", () => {
  test("is declared with its title, category and icon", () => {
    expect(commands.find((c) => c.command === ID)).toEqual({
      command: ID,
      title: "Draft Pull Request Description",
      category: "Nimbus",
      icon: "$(git-pull-request-create)",
    });
  });

  test("stays in the Command Palette", () => {
    expect(palette.find((m) => m.command === ID)).toBeUndefined();
  });

  test("sits in the Source Control title bar and on Your branch", () => {
    expect(scmTitle.find((m) => m.command === ID)).toEqual({
      command: ID,
      when: "scmProvider == git",
      group: "navigation",
    });
    expect(viewTitle.find((m) => m.command === ID)).toEqual({
      command: ID,
      when: "view == nimbus.branchView",
      group: "navigation",
    });
  });

  test("the secret-files setting names it", () => {
    expect(configProperties["nimbus.scm.skipSecretFiles"]?.description).toContain(
      "Draft Pull Request Description",
    );
  });
});
