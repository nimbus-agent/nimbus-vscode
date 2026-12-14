// Whether a document is a Terraform file. Pure: no `vscode`.

export function isTerraformFile(fileName: string, languageId: string): boolean {
  const base = fileName.replaceAll("\\", "/").toLowerCase();
  return languageId === "terraform" || base.endsWith(".tf") || base.endsWith(".tfvars");
}
