// Which package the user means: what may be asked for, and what the input box
// starts with. Pure, no `vscode`.

const NAME_MAX = 214;

/** Why `v` cannot be asked for, or undefined when it can. */
export function validatePackageName(v: string): string | undefined {
  const t = v.trim();
  if (t === "") return "Enter a package name.";
  if (t.length > NAME_MAX) return `At most ${NAME_MAX} characters.`;
  if (/[\s\p{Cc}\p{Cf}]/u.test(t)) return "A package name has no spaces.";
  return undefined;
}

/** The active editor, as far as the pre-fill reads it. */
export type PackageEditor = {
  fileName: string;
  selectionText: string;
  /** The cursor's line, zero-based. */
  line: number;
  lineAt(line: number): string;
};

const SECTIONS = new Set([
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
]);
// The space after the comma sits inside its group: two runs of space side by side backtrack.
const ENTRY = /^\s*"([^"\\]+)"\s*:\s*"[^"]*"\s*(?:,\s*)?$/;
const OPENER = /^\s*"([^"\\]+)"\s*:\s*\{\s*$/;

/**
 * The package on the cursor's line of a `package.json`, when that line is an
 * entry of a dependency section written one per line, as npm writes it.
 */
function dependencyAt(editor: PackageEditor): string | undefined {
  if (!/(^|[\\/])package\.json$/i.test(editor.fileName)) return undefined;
  const name = ENTRY.exec(editor.lineAt(editor.line))?.[1];
  if (name === undefined) return undefined;
  for (let i = editor.line - 1; i >= 0; i--) {
    const text = editor.lineAt(i);
    const section = OPENER.exec(text)?.[1];
    if (section !== undefined) return SECTIONS.has(section) ? name : undefined;
    if (text.trim() !== "" && !ENTRY.test(text)) return undefined;
  }
  return undefined;
}

/** What the input box starts with: a selected name, else the dependency at the cursor, else nothing. */
export function suggestedPackage(editor: PackageEditor | undefined): string {
  if (editor === undefined) return "";
  const selected = editor.selectionText.trim();
  if (validatePackageName(selected) === undefined) return selected;
  const name = dependencyAt(editor);
  return name !== undefined && validatePackageName(name) === undefined ? name : "";
}
