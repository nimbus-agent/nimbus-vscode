import { ADVISORY_TAB_LINE } from "./advisory.js";

// The remediation text for an incident record: command text to copy, never run.
// Pure: no `vscode`.

export const RECORD_ID = /^inc_[0-9a-f]{16}$/;

export function isRecordId(id: string): boolean {
  return RECORD_ID.test(id);
}

/** The "act on it at the terminal" section of the record tab. */
/** `advisory` true only when the Gateway said so: the commands stay, a sentence is added. */
export function remediationMarkdown(id: string, advisory = false): string {
  const heading = "## To act on it, at the terminal";
  if (!isRecordId(id)) {
    return `${heading}\n\nThis record's id is not in the expected form; run \`nimbus incident list\` and copy it from there.`;
  }
  return [
    heading,
    "To see the remediation proposals for this incident, run:",
    `\`\`\`sh\nnimbus incident remediate ${id}\n\`\`\``,
    "The Gateway works them out and stores them when you run this. To see what one would do without running it, pick it by its number, replacing N with the proposal's number:",
    `\`\`\`sh\nnimbus incident remediate ${id} --pick N --dry-run\n\`\`\``,
    "To run one, drop --dry-run; you approve it at the terminal. The editor cannot run either.",
    ...(advisory ? [ADVISORY_TAB_LINE] : []),
  ].join("\n\n");
}
