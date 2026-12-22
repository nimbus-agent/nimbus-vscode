// What a failed branch read was.

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "object" && e !== null) {
    const message: unknown = (e as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(e);
}

export function isMethodNotFound(e: unknown): boolean {
  if (typeof e === "object" && e !== null && (e as { code?: unknown }).code === -32601) {
    return true;
  }
  return errorText(e).includes("Method not found");
}

export function isReviewsForbidden(e: unknown): boolean {
  const code: unknown =
    typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
  return (
    code === "ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT" ||
    errorText(e).includes("ERR_ITEMS_REVIEWS_FORBIDDEN_CLIENT")
  );
}
