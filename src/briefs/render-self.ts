import { nameOr } from "../email-shaped.js";
import { inlineCode, oneLine, plainLine, proseLine } from "../markdown-text.js";
import { isRec } from "../record.js";

// The *Who* section shared by the standup and the contribution-record tabs.
// Pure. An e-mail-shaped name is never shown.

const SOURCE_SENTENCES = new Map<string, string>([
  [
    "override",
    "Who you are comes from `me_person_id` under `[user]` in the Gateway's nimbus.toml; the Gateway does not check it against the index.",
  ],
  ["github", "Matched from the account signed in to the GitHub connector."],
  ["git", "Matched from `git config user.email` on the Gateway's machine."],
  [
    "os",
    "Matched from your OS user name against indexed GitHub logins — a guess. If a section below is empty, the guess may be why.",
  ],
]);

export const NO_PERSON_ROW =
  "No person record carries this id, so a section may be empty for that reason rather than because nothing happened.";

export function whoLines(
  name: string | null,
  source: string,
  opts: { personRowExists?: boolean; githubAccount?: unknown },
): string[] {
  const shown = name === null ? "" : nameOr(name, "");
  const about = shown === "" ? "you" : proseLine(shown, 200) || "you";
  const out = [`About: ${about}`, ""];
  const src = oneLine(source);
  const sentence = SOURCE_SENTENCES.get(src);
  if (sentence !== undefined) out.push(sentence, "");
  else if (src !== "") out.push(`Identified by: ${inlineCode(plainLine(src, 200))}.`, "");
  if (opts.personRowExists === false) out.push(NO_PERSON_ROW, "");
  const github = opts.githubAccount;
  if (isRec(github) && github.counted === true) {
    const display = typeof github.displayName === "string" ? nameOr(github.displayName, "") : "";
    const label = proseLine(display, 200);
    out.push(
      label ? `Also counted: ${label}, your GitHub account.` : "Also counted: your GitHub account.",
      "",
    );
  }
  return out;
}
