import { describe, expect, test } from "vitest";

import { authFieldsFor, GENERIC_FIELD, isKnownProvider } from "../../src/connectors/catalog.js";

describe("authFieldsFor", () => {
  test.each(["github", "gitlab"])(
    "%s asks for a masked token, then for the address of an own server, which may stay empty",
    (serviceId) => {
      expect(authFieldsFor(serviceId).map((f) => [f.name, f.secret, f.required])).toEqual([
        ["personalAccessToken", true, true],
        ["apiBaseUrl", false, false],
      ]);
    },
  );

  test("Jira asks for its three fields, in order, and masks only the token", () => {
    expect(authFieldsFor("jira").map((f) => [f.name, f.secret])).toEqual([
      ["atlassianEmail", false],
      ["apiBaseUrl", false],
      ["token", true],
    ]);
  });

  test("aws is deliberately absent: its secret field name is not in the client's JSDoc", () => {
    expect(isKnownProvider("aws")).toBe(false);
    expect(authFieldsFor("aws")).toEqual([GENERIC_FIELD]);
  });

  test("an OAuth provider needs no fields — the Gateway drives the browser", () => {
    expect(authFieldsFor("google_drive")).toEqual([]);
    expect(isKnownProvider("google_drive")).toBe(true);
  });

  test("every service the Gateway signs in through the browser asks for nothing", () => {
    const browser = [
      "google_drive",
      "gmail",
      "google_meet",
      "google_calendar",
      "onedrive",
      "outlook",
      "teams",
      "slack",
      "notion",
      "mendeley",
      "zoom",
      "hubspot",
      "miro",
      "canva",
      "figma",
      "salesforce",
      "workday",
    ];
    expect(browser.filter((id) => !isKnownProvider(id) || authFieldsFor(id).length > 0)).toEqual(
      [],
    );
  });

  test("Bitbucket asks for the account email and an API token", () => {
    expect(authFieldsFor("bitbucket").map((f) => [f.name, f.secret, f.required])).toEqual([
      ["bitbucketUsername", false, true],
      ["token", true, true],
    ]);
  });

  test("Azure asks for the tenant id, client id and client secret", () => {
    expect(authFieldsFor("azure").map((f) => [f.name, f.secret, f.required])).toEqual([
      ["azureTenantId", false, true],
      ["azureClientId", false, true],
      ["azureClientSecret", true, true],
    ]);
  });

  test("an unknown provider is not known, and gets the generic descriptor", () => {
    expect(isKnownProvider("mcp_acme")).toBe(false);
    expect(authFieldsFor("mcp_acme")).toEqual([GENERIC_FIELD]);
    expect(GENERIC_FIELD.secret).toBe(true);
  });
});
