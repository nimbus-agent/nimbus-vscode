// A refusal as the client throws it: an Error carrying the JSON-RPC code and, when given, its data.

export const rpcError = (code: number, message: string, data?: unknown) =>
  Object.assign(new Error(message), { code, ...(data === undefined ? {} : { data }) });

/** What a Gateway without the method answers. */
export const methodNotFound = () => rpcError(-32601, "Method not found");
