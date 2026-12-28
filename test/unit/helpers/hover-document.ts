/** The part of a text document that a hover provider reads. */
export const hoverDocument = (fsPath: string) => ({
  uri: { fsPath, toString: () => `file://${fsPath}` },
});
